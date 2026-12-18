//! Sigwell chart renderer (T23): WebGPU / WebGL2 backends, scales, tick selection, render-on-demand loop.
//! The TS wrapper (`src/`) owns backend fallback order and caching; Rust tries exactly one backend per call.

pub mod backend;
pub mod frame;
pub mod panic;
pub mod prim;
pub mod scale;
pub mod ticks;

use backend::webgl2::WebGl2Backend;
use backend::webgpu::WebGpuBackend;
use backend::*;
use frame::*;
use prim::PlotCtx;
use prim::line::{AREA_PIPELINE, DEFAULT_LINE_WIDTH, LINE_PIPELINE, LineChart, LinePipelines};
use prim::rect::{RECT_PIPELINE, RectChart};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

const TEST_RECT: PipelineDesc = PipelineDesc {
    label: "test_rect",
    wgsl: include_str!("../shaders/test_rect.wgsl"),
    glsl_vert: include_str!("../shaders/test_rect.vert.glsl"),
    glsl_frag: include_str!("../shaders/test_rect.frag.glsl"),
    buffers: &[],
    topology: Topology::TriangleStrip,
};

thread_local! {
    static LIVE: Cell<u32> = const { Cell::new(0) };
    static CREATED: Cell<u32> = const { Cell::new(0) };
    static DESTROYED: Cell<u32> = const { Cell::new(0) };
}

#[wasm_bindgen(start)]
fn start() {
    panic::install();
}

struct Inner {
    canvas: HtmlCanvasElement,
    backend: Box<dyn Backend>,
    frame: FrameState,
    spec: Option<ChartSpec>,
    css: (f64, f64),
    /// Drawing-buffer size in physical px (what `resize` set).
    buf: (u32, u32),
    dpr: f64,
    test_pattern: bool,
    layout: Layout,
    test_pipeline: PipelineId,
    pipes: LinePipelines,
    line: LineChart,
    rect_pipe: PipelineId,
    rects: RectChart,
    next_buffer: u32,
    raf_cb: Option<Closure<dyn FnMut()>>,
    raf_id: Option<i32>,
    vis_cb: Option<Closure<dyn FnMut()>>,
    destroyed: bool,
}

impl Inner {
    fn draw(&mut self) {
        let mut calls = Vec::new();
        if self.test_pattern {
            calls.push(DrawCall {
                pipeline: self.test_pipeline,
                buffers: Vec::new(),
                uniforms: test_rect_uniforms(self.css.0, self.css.1, self.layout.plot),
                vertex_count: 4,
                instance_count: 1,
                scissor: None,
            });
        }
        if let Some(spec) = &self.spec {
            if matches!(spec.kind, Kind::Line | Kind::Area) && self.line.data.n() > 0 {
                if spec.kind == Kind::Area {
                    let next = &mut self.next_buffer;
                    self.line.ensure_area(&mut *self.backend, &mut || {
                        *next += 1;
                        BufferId(*next)
                    });
                }
                let ctx = PlotCtx {
                    kind: spec.kind,
                    log: spec.y.ty == YType::Log,
                    xdomain: (self.layout.x.domain[0], self.layout.x.domain[1]),
                    ydomain: (self.layout.y.domain[0], self.layout.y.domain[1]),
                    plot: self.layout.plot,
                    scale: (
                        self.buf.0 as f64 / self.css.0.max(1.0),
                        self.buf.1 as f64 / self.css.1.max(1.0),
                    ),
                    buf: self.buf,
                    line_width_css: spec.line_width.unwrap_or(DEFAULT_LINE_WIDTH),
                    dash_from_x: spec.dash_from_x,
                };
                calls.extend(self.line.draw_calls(&self.pipes, &ctx));
            }
        }
        if let Some(spec) = &self.spec {
            if matches!(spec.kind, Kind::Bar | Kind::StackedBar) && self.rects.data.n > 0 {
                let (yd0, yd1) = (self.layout.y.domain[0], self.layout.y.domain[1]);
                let ctx = PlotCtx {
                    kind: spec.kind,
                    log: spec.y.ty == YType::Log,
                    xdomain: (self.layout.x.domain[0], self.layout.x.domain[1]),
                    // A y category axis runs top-down: index 0 at the top.
                    ydomain: if spec.y.ty == YType::Category {
                        (yd1, yd0)
                    } else {
                        (yd0, yd1)
                    },
                    plot: self.layout.plot,
                    scale: (
                        self.buf.0 as f64 / self.css.0.max(1.0),
                        self.buf.1 as f64 / self.css.1.max(1.0),
                    ),
                    buf: self.buf,
                    line_width_css: 0.0,
                    dash_from_x: None,
                };
                calls.extend(self.rects.draw_calls(self.rect_pipe, &ctx));
            }
        }
        self.backend.draw(CLEAR_RGBA, &calls);
    }

    fn relayout(&mut self) {
        let spec = self.spec.as_ref();
        self.layout = match spec {
            Some(s) if matches!(s.kind, Kind::Bar | Kind::StackedBar) => {
                let plot = plot_rect_with(self.css.0, self.css.1, s.margins());
                let (xd, yd) = self.rects.data.domains(s, &plot);
                compute_layout_domains(self.css.0, self.css.1, spec, xd, Some(yd))
            }
            Some(s) if self.line.data.has_columns() => {
                let plot = plot_rect_with(self.css.0, self.css.1, s.margins());
                let xd = self.line.data.x_domain(&s.x);
                let yd = self.line.data.y_domain(&s.y, y_tick_target(&plot));
                compute_layout_domains(self.css.0, self.css.1, spec, xd, Some(yd))
            }
            _ => compute_layout(self.css.0, self.css.1, spec),
        };
    }

    fn window(&self) -> Option<f64> {
        self.spec.as_ref().and_then(|s| s.x.window)
    }

    /// Window compaction for `set_spec` / appends. Returns true when points were dropped.
    fn compact(&mut self) -> bool {
        let w = self.window();
        let next = &mut self.next_buffer;
        self.line.compact(
            &mut *self.backend,
            &mut || {
                *next += 1;
                BufferId(*next)
            },
            w,
        )
    }
}

/// Mark dirty and schedule at most one animation frame.
fn invalidate(rc: &Rc<RefCell<Inner>>) {
    let mut i = rc.borrow_mut();
    if i.destroyed {
        return;
    }
    i.frame.dirty = true;
    schedule(&mut i);
}

fn schedule(i: &mut Inner) {
    if i.destroyed || !i.frame.want_frame() {
        return;
    }
    if let (Some(w), Some(cb)) = (web_sys::window(), i.raf_cb.as_ref()) {
        i.raf_id = w.request_animation_frame(cb.as_ref().unchecked_ref()).ok();
    }
}

fn hidden() -> bool {
    web_sys::window()
        .and_then(|w| w.document())
        .map(|d| d.hidden())
        .unwrap_or(false)
}

#[wasm_bindgen]
pub struct Renderer {
    inner: Rc<RefCell<Inner>>,
}

/// kind = "webgpu" | "webgl2". Errors (exact strings): `webgpu-unavailable`, `webgpu-context-failed`,
/// `webgl2-unavailable`, `bad-kind`.
#[wasm_bindgen]
pub async fn create_renderer(
    canvas: HtmlCanvasElement,
    kind: String,
    on_event: js_sys::Function,
) -> Result<Renderer, JsValue> {
    let (backend, (test_pipeline, pipes, rect_pipe)): (
        Box<dyn Backend>,
        (PipelineId, LinePipelines, PipelineId),
    ) = match kind.as_str() {
        "webgpu" => {
            let mut b = WebGpuBackend::new(&canvas, on_event).await?;
            let made = b
                .validated(|b| {
                    (
                        b.create_pipeline(&TEST_RECT),
                        LinePipelines {
                            line: b.create_pipeline(&LINE_PIPELINE),
                            area: b.create_pipeline(&AREA_PIPELINE),
                        },
                        b.create_pipeline(&RECT_PIPELINE),
                    )
                })
                .await;
            match made {
                Ok(p) => (Box::new(b), p),
                Err(e) => {
                    b.destroy();
                    return Err(e);
                }
            }
        }
        "webgl2" => {
            let mut b = WebGl2Backend::new(&canvas, on_event)?;
            let made = b.try_create_pipeline(&TEST_RECT).and_then(|t| {
                Ok((
                    t,
                    LinePipelines {
                        line: b.try_create_pipeline(&LINE_PIPELINE)?,
                        area: b.try_create_pipeline(&AREA_PIPELINE)?,
                    },
                    b.try_create_pipeline(&RECT_PIPELINE)?,
                ))
            });
            match made {
                Ok(p) => (Box::new(b), p),
                Err(e) => {
                    web_sys::console::error_1(&format!("webgl2 pipelines: {e}").into());
                    b.destroy();
                    return Err("webgl2-unavailable".into());
                }
            }
        }
        _ => return Err("bad-kind".into()),
    };
    LIVE.with(|c| c.set(c.get() + 1));
    CREATED.with(|c| c.set(c.get() + 1));

    let css = (canvas.client_width() as f64, canvas.client_height() as f64);
    let buf = (canvas.width(), canvas.height());
    let dpr = web_sys::window()
        .map(|w| w.device_pixel_ratio())
        .unwrap_or(1.0);
    let inner = Rc::new(RefCell::new(Inner {
        canvas,
        backend,
        frame: FrameState::default(),
        spec: None,
        css,
        buf,
        dpr,
        test_pattern: false,
        layout: compute_layout(css.0, css.1, None),
        test_pipeline,
        pipes,
        line: LineChart::default(),
        rect_pipe,
        rects: RectChart::default(),
        next_buffer: 0,
        raf_cb: None,
        raf_id: None,
        vis_cb: None,
        destroyed: false,
    }));

    let weak = Rc::downgrade(&inner);
    let raf = Closure::<dyn FnMut()>::new(move || {
        let Some(rc) = weak.upgrade() else { return };
        let mut i = rc.borrow_mut();
        i.raf_id = None;
        if i.destroyed {
            return;
        }
        if i.frame.on_frame(hidden()) {
            i.draw();
        }
    });
    let weak = Rc::downgrade(&inner);
    let vis = Closure::<dyn FnMut()>::new(move || {
        let Some(rc) = weak.upgrade() else { return };
        let mut i = rc.borrow_mut();
        if !hidden() && i.frame.dirty {
            schedule(&mut i);
        }
    });
    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
        let _ =
            doc.add_event_listener_with_callback("visibilitychange", vis.as_ref().unchecked_ref());
    }
    {
        let mut i = inner.borrow_mut();
        i.raf_cb = Some(raf);
        i.vis_cb = Some(vis);
    }
    invalidate(&inner);
    Ok(Renderer { inner })
}

#[wasm_bindgen]
impl Renderer {
    /// "webgpu" | "webgl2"
    pub fn backend(&self) -> String {
        self.inner.borrow().backend.kind().as_str().to_string()
    }

    /// Sets canvas.width/height = round(css * dpr), at most 4096 px per side. When capped, only the
    /// drawing-buffer resolution drops; layout and uniforms stay in CSS px.
    pub fn resize(&mut self, css_w: f64, css_h: f64, dpr: f64) {
        if !(css_w.is_finite() && css_h.is_finite() && dpr.is_finite()) || dpr <= 0.0 {
            return;
        }
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return;
            }
            let (w, h) = (css_w.max(1.0), css_h.max(1.0));
            i.css = (w, h);
            i.dpr = dpr;
            let (pw, ph) = buffer_px(w, h, dpr);
            i.backend.resize(pw, ph);
            i.buf = (pw, ph);
            i.relayout();
        }
        invalidate(&self.inner);
    }

    pub fn set_spec(&mut self, spec: JsValue) -> Result<(), JsValue> {
        let spec: ChartSpec = serde_wasm_bindgen::from_value(spec)
            .map_err(|e| JsValue::from_str(&format!("invalid ChartSpec: {e}")))?;
        {
            let mut i = self.inner.borrow_mut();
            i.spec = Some(spec);
            i.compact();
            i.relayout();
        }
        invalidate(&self.inner);
        Ok(())
    }

    /// This ticket's only drawing: clear + one rect.
    pub fn set_test_pattern(&mut self, on: bool) {
        self.inner.borrow_mut().test_pattern = on;
        invalidate(&self.inner);
    }

    /// `Layout` for the overlay (T26): plot rect and axis ticks in CSS px, y growing downward.
    pub fn layout(&self) -> JsValue {
        use serde::Serialize;
        // `interval: None` must arrive as `null` (not `undefined`) for non-time axes.
        let ser = serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true);
        self.inner
            .borrow()
            .layout
            .serialize(&ser)
            .unwrap_or(JsValue::NULL)
    }

    pub fn frames_drawn(&self) -> u32 {
        self.inner.borrow().frame.frames_drawn
    }

    pub fn request_frame(&mut self) {
        invalidate(&self.inner);
    }

    /// Replaces the line/area data (T24). Errors are the exact strings of the ticket (`columns: ...`).
    /// `ys` is an `Array` of `Float32Array`, one per series.
    pub fn set_columns(
        &mut self,
        x: &[f64],
        ys: js_sys::Array,
        colors: &[u32],
    ) -> Result<(), JsValue> {
        let cols = float_arrays(&ys, "columns")?;
        let refs: Vec<&[f32]> = cols.iter().map(|v| v.as_slice()).collect();
        prim::line::validate_columns(x, &refs, colors).map_err(|e| JsValue::from_str(&e))?;
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return Ok(());
            }
            if i.spec
                .as_ref()
                .is_some_and(|s| !matches!(s.kind, Kind::Line | Kind::Area))
            {
                return Err("columns: data needs kind line or area".into());
            }
            let Inner {
                backend,
                line,
                next_buffer,
                ..
            } = &mut *i;
            line.set_columns(
                &mut **backend,
                &mut || {
                    *next_buffer += 1;
                    BufferId(*next_buffer)
                },
                x,
                &refs,
                colors,
            )
            .map_err(|e| JsValue::from_str(&e))?;
            i.relayout();
        }
        invalidate(&self.inner);
        Ok(())
    }

    /// Appends points to every series without re-uploading the buffers (T24). Same series count, `x[0] >= last x`.
    pub fn append_columns(&mut self, x: &[f64], ys: js_sys::Array) -> Result<(), JsValue> {
        let cols = float_arrays(&ys, "append")?;
        let refs: Vec<&[f32]> = cols.iter().map(|v| v.as_slice()).collect();
        let changed = {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return Ok(());
            }
            let window = i.window();
            let Inner {
                backend,
                line,
                next_buffer,
                ..
            } = &mut *i;
            let changed = line
                .append_columns(
                    &mut **backend,
                    &mut || {
                        *next_buffer += 1;
                        BufferId(*next_buffer)
                    },
                    x,
                    &refs,
                    window,
                )
                .map_err(|e| JsValue::from_str(&e))?;
            if changed {
                i.relayout();
            }
            changed
        };
        if changed {
            invalidate(&self.inner);
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    /// Replaces the rects of a bar chart (T25). Errors are the exact strings of the ticket (`rects: ...`).
    /// `n_keys` = `keys.length`. Call `set_spec` first.
    pub fn set_rects(
        &mut self,
        x0: &[f64],
        x1: &[f64],
        y0: &[f32],
        y1: &[f32],
        color: &[u32],
        series: &[u16],
        n_keys: u32,
    ) -> Result<(), JsValue> {
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return Ok(());
            }
            prim::rect::validate_rects(
                i.spec.as_ref(),
                [
                    x0.len(),
                    x1.len(),
                    y0.len(),
                    y1.len(),
                    color.len(),
                    series.len(),
                ],
                series,
                n_keys as usize,
            )
            .map_err(|e| JsValue::from_str(&e))?;
            let packed = prim::rect::pack_rects(x0, x1, y0, y1, color, series);
            let Inner {
                backend,
                rects,
                next_buffer,
                ..
            } = &mut *i;
            rects.set_rects(
                &mut **backend,
                &mut || {
                    *next_buffer += 1;
                    BufferId(*next_buffer)
                },
                &packed,
                n_keys as usize,
            );
            i.relayout();
        }
        invalidate(&self.inner);
        Ok(())
    }

    /// Removes the rects (nothing is drawn).
    pub fn clear_rects(&mut self) {
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return;
            }
            let Inner { backend, rects, .. } = &mut *i;
            rects.clear(&mut **backend);
            i.relayout();
        }
        invalidate(&self.inner);
    }

    /// Removes the line/area data (nothing is drawn).
    pub fn clear_columns(&mut self) {
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return;
            }
            let Inner { backend, line, .. } = &mut *i;
            line.clear(&mut **backend);
            i.relayout();
        }
        invalidate(&self.inner);
    }

    /// Hides series (T26 legend): one byte per index into `keys`, 1 = hidden. Applies to lines/areas and rects. Hidden
    /// series are not drawn and the value-axis domain and layout are recomputed over the visible ones. A mask that
    /// would hide every series is ignored (everything visible). A new `set_columns` / `set_rects` resets the mask.
    pub fn set_hidden(&mut self, mask: &[u8]) {
        {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return;
            }
            let Inner {
                backend,
                line,
                rects,
                ..
            } = &mut *i;
            line.set_hidden(mask);
            rects.set_hidden(&mut **backend, mask);
            i.relayout();
        }
        invalidate(&self.inner);
    }

    /// Draws every series except `series` dimmed (and that one on top). `-1` or out of range = none.
    pub fn set_highlight(&mut self, series: i32) {
        {
            let mut i = self.inner.borrow_mut();
            i.line.set_highlight(series);
            i.rects.set_highlight(series);
        }
        invalidate(&self.inner);
    }

    /// Draws synchronously, ignoring the dirty flag and RAF (tests and benchmarks).
    #[cfg(feature = "debug-tools")]
    pub fn debug_draw_now(&mut self) {
        let mut i = self.inner.borrow_mut();
        if !i.destroyed {
            i.draw();
        }
    }

    /// RGBA of one pixel, CSS coordinates, y from the top. WebGL2 only (empty on WebGPU). Call right after
    /// `debug_draw_now` in the same task: the drawing buffer is cleared after compositing.
    #[cfg(feature = "debug-tools")]
    pub fn debug_read_pixel(&self, x_css: u32, y_css: u32) -> Vec<u8> {
        let i = self.inner.borrow();
        let sx = i.buf.0 as f64 / i.css.0.max(1.0);
        let sy = i.buf.1 as f64 / i.css.1.max(1.0);
        i.backend
            .read_pixel(
                (x_css as f64 * sx).floor() as u32,
                (y_css as f64 * sy).floor() as u32,
            )
            .map(|p| p.to_vec())
            .unwrap_or_default()
    }

    /// Draws `frames` times back to back, waits for the GPU and returns the average ms per frame
    /// (not capped by vsync).
    #[cfg(feature = "debug-tools")]
    pub async fn debug_bench(&self, frames: u32) -> f64 {
        let frames = frames.max(1);
        let now = || {
            web_sys::window()
                .and_then(|w| w.performance())
                .map(|p| p.now())
                .unwrap_or(0.0)
        };
        let t0 = now();
        for _ in 0..frames {
            let mut i = self.inner.borrow_mut();
            if i.destroyed {
                return 0.0;
            }
            i.draw();
        }
        let pending = self.inner.borrow().backend.finish();
        if let Some(p) = pending {
            let _ = wasm_bindgen_futures::JsFuture::from(p).await;
        }
        (now() - t0) / frames as f64
    }

    /// Frees every GPU buffer/pipeline and drops the context.
    pub fn destroy(self) {
        let mut i = self.inner.borrow_mut();
        if i.destroyed {
            return;
        }
        i.destroyed = true;
        if let (Some(w), Some(id)) = (web_sys::window(), i.raf_id.take()) {
            let _ = w.cancel_animation_frame(id);
        }
        if let (Some(doc), Some(vis)) = (
            web_sys::window().and_then(|w| w.document()),
            i.vis_cb.take(),
        ) {
            let _ = doc.remove_event_listener_with_callback(
                "visibilitychange",
                vis.as_ref().unchecked_ref(),
            );
        }
        i.raf_cb = None;
        i.backend.destroy();
        let _ = &i.canvas;
        LIVE.with(|c| c.set(c.get().saturating_sub(1)));
        DESTROYED.with(|c| c.set(c.get() + 1));
    }
}

/// Rust-side API for the primitives (T24/T25); not exported to JS.
impl Renderer {
    /// Monotonically increasing buffer ids.
    pub fn alloc_buffer_id(&mut self) -> BufferId {
        let mut i = self.inner.borrow_mut();
        i.next_buffer += 1;
        BufferId(i.next_buffer)
    }
}

#[wasm_bindgen]
pub fn ticks_linear(min: f64, max: f64, target: u32) -> Vec<f64> {
    ticks::ticks_linear(min, max, target)
}

#[wasm_bindgen]
pub fn ticks_time(min_ms: f64, max_ms: f64, target: u32) -> Vec<f64> {
    ticks::ticks_time(min_ms, max_ms, target)
}

#[wasm_bindgen]
pub fn set_panic_reporter(cb: js_sys::Function) {
    panic::install();
    panic::set_reporter(cb);
}

/// `Array` of `Float32Array` to owned vectors; `Err("<prefix>: y[<i>] is not a Float32Array")`.
fn float_arrays(ys: &js_sys::Array, prefix: &str) -> Result<Vec<Vec<f32>>, JsValue> {
    (0..ys.length())
        .map(|i| {
            ys.get(i)
                .dyn_into::<js_sys::Float32Array>()
                .map(|a| a.to_vec())
                .map_err(|_| JsValue::from_str(&format!("{prefix}: y[{i}] is not a Float32Array")))
        })
        .collect()
}

/// `{ live_renderers, contexts_created, contexts_destroyed, bytes_uploaded }`
#[wasm_bindgen]
pub fn debug_counters() -> JsValue {
    let o = js_sys::Object::new();
    let set = |k: &str, v: u32| {
        let _ = js_sys::Reflect::set(&o, &k.into(), &v.into());
    };
    set("live_renderers", LIVE.with(|c| c.get()));
    set("contexts_created", CREATED.with(|c| c.get()));
    set("contexts_destroyed", DESTROYED.with(|c| c.get()));
    let _ = js_sys::Reflect::set(
        &o,
        &"bytes_uploaded".into(),
        &(prim::bytes_uploaded() as f64).into(),
    );
    o.into()
}

/// Test-only: panics (the panic hook reports it, then `panic = "abort"` traps).
#[cfg(feature = "debug-panic")]
#[wasm_bindgen]
pub fn __debug_panic() {
    panic!("debug panic from __debug_panic");
}
