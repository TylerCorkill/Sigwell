//! Pulse chart renderer (T23): WebGPU / WebGL2 backends, scales, tick selection, render-on-demand loop.
//! The TS wrapper (`src/`) owns backend fallback order and caching; Rust tries exactly one backend per call.

pub mod backend;
pub mod frame;
pub mod panic;
pub mod scale;
pub mod ticks;

use backend::webgl2::WebGl2Backend;
use backend::webgpu::WebGpuBackend;
use backend::*;
use frame::*;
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
    dpr: f64,
    test_pattern: bool,
    layout: Layout,
    test_pipeline: PipelineId,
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
            });
        }
        self.backend.draw(CLEAR_RGBA, &calls);
    }

    fn relayout(&mut self) {
        self.layout = compute_layout(self.css.0, self.css.1, self.spec.as_ref());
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
    let (backend, test_pipeline): (Box<dyn Backend>, PipelineId) = match kind.as_str() {
        "webgpu" => {
            let mut b = WebGpuBackend::new(&canvas, on_event).await?;
            match b.validated(|b| b.create_pipeline(&TEST_RECT)).await {
                Ok(p) => (Box::new(b), p),
                Err(e) => {
                    b.destroy();
                    return Err(e);
                }
            }
        }
        "webgl2" => {
            let mut b = WebGl2Backend::new(&canvas, on_event)?;
            match b.try_create_pipeline(&TEST_RECT) {
                Ok(p) => (Box::new(b), p),
                Err(e) => {
                    web_sys::console::error_1(&format!("webgl2 test pipeline: {e}").into());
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
    let dpr = web_sys::window()
        .map(|w| w.device_pixel_ratio())
        .unwrap_or(1.0);
    let inner = Rc::new(RefCell::new(Inner {
        canvas,
        backend,
        frame: FrameState::default(),
        spec: None,
        css,
        dpr,
        test_pattern: false,
        layout: compute_layout(css.0, css.1, None),
        test_pipeline,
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
        serde_wasm_bindgen::to_value(&self.inner.borrow().layout).unwrap_or(JsValue::NULL)
    }

    pub fn frames_drawn(&self) -> u32 {
        self.inner.borrow().frame.frames_drawn
    }

    pub fn request_frame(&mut self) {
        invalidate(&self.inner);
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

/// `{ live_renderers, contexts_created, contexts_destroyed }`
#[wasm_bindgen]
pub fn debug_counters() -> JsValue {
    let o = js_sys::Object::new();
    let set = |k: &str, v: u32| {
        let _ = js_sys::Reflect::set(&o, &k.into(), &v.into());
    };
    set("live_renderers", LIVE.with(|c| c.get()));
    set("contexts_created", CREATED.with(|c| c.get()));
    set("contexts_destroyed", DESTROYED.with(|c| c.get()));
    o.into()
}

/// Test-only: panics (the panic hook reports it, then `panic = "abort"` traps).
#[cfg(feature = "debug-panic")]
#[wasm_bindgen]
pub fn __debug_panic() {
    panic!("debug panic from __debug_panic");
}
