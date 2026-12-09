//! WebGL2 backend. Context loss: `webglcontextlost` marks the backend lost (draws are skipped),
//! `webglcontextrestored` rebuilds pipelines and buffers from the CPU copies; no restore within
//! 5 s reports `fatal-lost`.

use super::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::{Rc, Weak};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use web_sys::{
    Event, HtmlCanvasElement, WebGl2RenderingContext as Gl, WebGlBuffer, WebGlProgram, WebGlShader,
    WebGlVertexArrayObject,
};

const RESTORE_TIMEOUT_MS: i32 = 5000;

struct Pipeline {
    desc: PipelineDesc,
    program: Option<WebGlProgram>,
    vao: Option<WebGlVertexArrayObject>,
}

struct Buf {
    cpu: Vec<u8>,
    gl: Option<WebGlBuffer>,
}

struct State {
    canvas: HtmlCanvasElement,
    gl: Gl,
    on_event: js_sys::Function,
    lost: bool,
    destroyed: bool,
    size: (u32, u32),
    pipelines: Vec<Pipeline>,
    buffers: HashMap<BufferId, Buf>,
    ubo: Option<WebGlBuffer>,
    last: Option<([f32; 4], Vec<DrawCall>)>,
    lose_timer: Option<i32>,
    timer_cb: Option<Closure<dyn FnMut()>>,
    listeners: Vec<(&'static str, Closure<dyn FnMut(Event)>)>,
}

pub struct WebGl2Backend {
    st: Rc<RefCell<State>>,
}

fn compile(gl: &Gl, kind: u32, src: &str) -> Result<WebGlShader, String> {
    let sh = gl.create_shader(kind).ok_or("create_shader failed")?;
    gl.shader_source(&sh, src);
    gl.compile_shader(&sh);
    if gl.get_shader_parameter(&sh, Gl::COMPILE_STATUS).as_bool() == Some(true) {
        Ok(sh)
    } else {
        Err(gl
            .get_shader_info_log(&sh)
            .unwrap_or_else(|| "shader compile failed".into()))
    }
}

fn format_info(f: VertexFormat) -> (i32, u32, bool, bool) {
    // (components, GL type, normalized, integer attribute)
    match f {
        VertexFormat::F32 => (1, Gl::FLOAT, false, false),
        VertexFormat::F32x2 => (2, Gl::FLOAT, false, false),
        VertexFormat::F32x4 => (4, Gl::FLOAT, false, false),
        VertexFormat::U32 => (1, Gl::UNSIGNED_INT, false, true),
        VertexFormat::Unorm8x4 => (4, Gl::UNSIGNED_BYTE, true, false),
    }
}

impl State {
    fn build_pipeline(gl: &Gl, desc: PipelineDesc) -> Result<Pipeline, String> {
        let vs = compile(gl, Gl::VERTEX_SHADER, desc.glsl_vert)?;
        let fs = compile(gl, Gl::FRAGMENT_SHADER, desc.glsl_frag)?;
        let program = gl.create_program().ok_or("create_program failed")?;
        gl.attach_shader(&program, &vs);
        gl.attach_shader(&program, &fs);
        gl.link_program(&program);
        gl.delete_shader(Some(&vs));
        gl.delete_shader(Some(&fs));
        if gl
            .get_program_parameter(&program, Gl::LINK_STATUS)
            .as_bool()
            != Some(true)
        {
            return Err(gl
                .get_program_info_log(&program)
                .unwrap_or_else(|| "link failed".into()));
        }
        let block = gl.get_uniform_block_index(&program, "U");
        if block != Gl::INVALID_INDEX {
            gl.uniform_block_binding(&program, block, 0);
        }
        let vao = gl.create_vertex_array();
        Ok(Pipeline {
            desc,
            program: Some(program),
            vao,
        })
    }

    /// Recreate every GPU object from descriptors and CPU copies (after context restore).
    fn rebuild(&mut self) {
        self.ubo = self.gl.create_buffer();
        for i in 0..self.pipelines.len() {
            let desc = self.pipelines[i].desc;
            match Self::build_pipeline(&self.gl, desc) {
                Ok(p) => self.pipelines[i] = p,
                Err(e) => {
                    web_sys::console::error_1(&format!("pipeline {}: {e}", desc.label).into())
                }
            }
        }
        for b in self.buffers.values_mut() {
            let buf = self.gl.create_buffer();
            self.gl.bind_buffer(Gl::ARRAY_BUFFER, buf.as_ref());
            self.gl
                .buffer_data_with_u8_array(Gl::ARRAY_BUFFER, &b.cpu, Gl::DYNAMIC_DRAW);
            b.gl = buf;
        }
    }

    fn draw_now(&self, clear: [f32; 4], calls: &[DrawCall]) {
        if self.lost || self.destroyed {
            return;
        }
        let gl = &self.gl;
        gl.viewport(0, 0, self.size.0 as i32, self.size.1 as i32);
        gl.disable(Gl::SCISSOR_TEST); // a previous frame's scissor must not clip the clear
        gl.clear_color(clear[0], clear[1], clear[2], clear[3]);
        gl.clear(Gl::COLOR_BUFFER_BIT);
        gl.enable(Gl::BLEND);
        gl.blend_func_separate(
            Gl::ONE,
            Gl::ONE_MINUS_SRC_ALPHA,
            Gl::ONE,
            Gl::ONE_MINUS_SRC_ALPHA,
        );
        for call in calls {
            let Some(p) = self.pipelines.get(call.pipeline.0 as usize) else {
                continue;
            };
            match call.scissor {
                Some([x, y, w, h]) => {
                    gl.enable(Gl::SCISSOR_TEST);
                    // Ours is y-from-top; GL's origin is the bottom-left.
                    let gl_y = self.size.1 as i32 - (y as i32 + h as i32);
                    gl.scissor(x as i32, gl_y, w as i32, h as i32);
                }
                None => gl.disable(Gl::SCISSOR_TEST),
            }
            let (Some(program), Some(vao)) = (&p.program, &p.vao) else {
                continue;
            };
            gl.use_program(Some(program));
            gl.bind_vertex_array(Some(vao));
            gl.bind_buffer(Gl::UNIFORM_BUFFER, self.ubo.as_ref());
            gl.buffer_data_with_u8_array(
                Gl::UNIFORM_BUFFER,
                bytemuck::cast_slice(&call.uniforms),
                Gl::DYNAMIC_DRAW,
            );
            gl.bind_buffer_base(Gl::UNIFORM_BUFFER, 0, self.ubo.as_ref());
            for (slot, id, offset) in &call.buffers {
                let Some(layout) = p.desc.buffers.iter().find(|l| l.slot == *slot) else {
                    continue;
                };
                let Some(buf) = self.buffers.get(id).and_then(|b| b.gl.as_ref()) else {
                    continue;
                };
                gl.bind_buffer(Gl::ARRAY_BUFFER, Some(buf));
                for a in layout.attrs {
                    let (n, ty, norm, int) = format_info(a.format);
                    let off = (*offset as i32) + a.offset as i32;
                    gl.enable_vertex_attrib_array(a.location);
                    if int {
                        gl.vertex_attrib_i_pointer_with_i32(
                            a.location,
                            n,
                            ty,
                            layout.stride as i32,
                            off,
                        );
                    } else {
                        gl.vertex_attrib_pointer_with_i32(
                            a.location,
                            n,
                            ty,
                            norm,
                            layout.stride as i32,
                            off,
                        );
                    }
                    let div = if layout.step == StepMode::Instance {
                        1
                    } else {
                        0
                    };
                    gl.vertex_attrib_divisor(a.location, div);
                }
            }
            let mode = match p.desc.topology {
                Topology::TriangleList => Gl::TRIANGLES,
                Topology::TriangleStrip => Gl::TRIANGLE_STRIP,
            };
            gl.draw_arrays_instanced(
                mode,
                0,
                call.vertex_count as i32,
                call.instance_count.max(1) as i32,
            );
        }
        gl.disable(Gl::SCISSOR_TEST);
        gl.bind_vertex_array(None);
    }
}

fn on_lost(weak: &Weak<RefCell<State>>, e: Event) {
    e.prevent_default(); // allows webglcontextrestored to fire
    let Some(st) = weak.upgrade() else { return };
    let mut s = st.borrow_mut();
    if s.destroyed {
        return;
    }
    s.lost = true;
    if let Some(t) = s.lose_timer.take() {
        clear_timeout(t);
    }
    let w = Rc::downgrade(&st);
    let cb = Closure::<dyn FnMut()>::new(move || {
        let Some(st) = w.upgrade() else { return };
        let fire = {
            let mut s = st.borrow_mut();
            s.lose_timer = None;
            s.lost && !s.destroyed
        };
        if fire {
            let f = st.borrow().on_event.clone();
            emit_event(&f, "fatal-lost", BackendKind::WebGl2);
        }
    });
    s.lose_timer = Some(set_timeout(cb.as_ref().unchecked_ref(), RESTORE_TIMEOUT_MS));
    s.timer_cb = Some(cb);
}

fn on_restored(weak: &Weak<RefCell<State>>) {
    let Some(st) = weak.upgrade() else { return };
    let f = {
        let mut s = st.borrow_mut();
        if s.destroyed {
            return;
        }
        if let Some(t) = s.lose_timer.take() {
            clear_timeout(t);
        }
        s.lost = false;
        s.rebuild();
        if let Some((clear, calls)) = s.last.clone() {
            s.draw_now(clear, &calls);
        }
        s.on_event.clone()
    };
    emit_event(&f, "recovered", BackendKind::WebGl2);
}

impl WebGl2Backend {
    /// `Err("webgl2-unavailable")` when no context can be obtained.
    pub fn new(canvas: &HtmlCanvasElement, on_event: js_sys::Function) -> Result<Self, JsValue> {
        let unavailable = || JsValue::from_str("webgl2-unavailable");
        let opts = js_sys::Object::new();
        for (k, v) in [
            ("antialias", true),
            ("premultipliedAlpha", true),
            ("alpha", true),
            ("preserveDrawingBuffer", false),
        ] {
            let _ = js_sys::Reflect::set(&opts, &k.into(), &v.into());
        }
        let gl = canvas
            .get_context_with_context_options("webgl2", &opts)
            .ok()
            .flatten()
            .and_then(|o| o.dyn_into::<Gl>().ok())
            .ok_or_else(unavailable)?;
        let ubo = gl.create_buffer();
        let st = Rc::new(RefCell::new(State {
            canvas: canvas.clone(),
            gl,
            on_event,
            lost: false,
            destroyed: false,
            size: (canvas.width(), canvas.height()),
            pipelines: Vec::new(),
            buffers: HashMap::new(),
            ubo,
            last: None,
            lose_timer: None,
            timer_cb: None,
            listeners: Vec::new(),
        }));
        let w1 = Rc::downgrade(&st);
        let lost = Closure::<dyn FnMut(Event)>::new(move |e| on_lost(&w1, e));
        let w2 = Rc::downgrade(&st);
        let restored = Closure::<dyn FnMut(Event)>::new(move |_| on_restored(&w2));
        canvas
            .add_event_listener_with_callback("webglcontextlost", lost.as_ref().unchecked_ref())
            .map_err(|_| unavailable())?;
        canvas
            .add_event_listener_with_callback(
                "webglcontextrestored",
                restored.as_ref().unchecked_ref(),
            )
            .map_err(|_| unavailable())?;
        st.borrow_mut().listeners = vec![
            ("webglcontextlost", lost),
            ("webglcontextrestored", restored),
        ];
        Ok(Self { st })
    }

    /// Like `Backend::create_pipeline` but reports shader compile/link errors.
    pub fn try_create_pipeline(&mut self, desc: &PipelineDesc) -> Result<PipelineId, String> {
        let mut s = self.st.borrow_mut();
        let p = State::build_pipeline(&s.gl, *desc)?;
        s.pipelines.push(p);
        Ok(PipelineId(s.pipelines.len() as u32 - 1))
    }
}

impl Backend for WebGl2Backend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebGl2
    }

    fn resize(&mut self, width_px: u32, height_px: u32) {
        let mut s = self.st.borrow_mut();
        s.canvas.set_width(width_px);
        s.canvas.set_height(height_px);
        s.size = (width_px, height_px);
    }

    fn write_buffer(&mut self, id: BufferId, bytes: &[u8], _usage: BufferUsage) {
        let mut s = self.st.borrow_mut();
        let gl_buf = if s.lost { None } else { s.gl.create_buffer() };
        if let Some(b) = &gl_buf {
            s.gl.bind_buffer(Gl::ARRAY_BUFFER, Some(b));
            s.gl.buffer_data_with_u8_array(Gl::ARRAY_BUFFER, bytes, Gl::DYNAMIC_DRAW);
        }
        if let Some(old) = s.buffers.insert(
            id,
            Buf {
                cpu: bytes.to_vec(),
                gl: gl_buf,
            },
        ) {
            if let Some(o) = old.gl {
                s.gl.delete_buffer(Some(&o));
            }
        }
    }

    fn write_buffer_range(&mut self, id: BufferId, offset_bytes: u64, bytes: &[u8]) {
        let mut s = self.st.borrow_mut();
        let lost = s.lost;
        let gl = s.gl.clone();
        let Some(b) = s.buffers.get_mut(&id) else {
            return;
        };
        let start = offset_bytes as usize;
        let end = start + bytes.len();
        if end > b.cpu.len() {
            web_sys::console::warn_1(&"write_buffer_range past end of buffer; ignored".into());
            return;
        }
        b.cpu[start..end].copy_from_slice(bytes);
        if let (false, Some(g)) = (lost, &b.gl) {
            gl.bind_buffer(Gl::ARRAY_BUFFER, Some(g));
            gl.buffer_sub_data_with_i32_and_u8_array(Gl::ARRAY_BUFFER, start as i32, bytes);
        }
    }

    fn alloc_buffer(&mut self, id: BufferId, capacity: usize, initial: &[u8]) {
        let mut s = self.st.borrow_mut();
        let gl_buf = if s.lost { None } else { s.gl.create_buffer() };
        if let Some(b) = &gl_buf {
            s.gl.bind_buffer(Gl::ARRAY_BUFFER, Some(b));
            s.gl.buffer_data_with_i32(Gl::ARRAY_BUFFER, capacity as i32, Gl::DYNAMIC_DRAW);
            if !initial.is_empty() {
                s.gl.buffer_sub_data_with_i32_and_u8_array(Gl::ARRAY_BUFFER, 0, initial);
            }
        }
        let mut cpu = vec![0u8; capacity];
        cpu[..initial.len()].copy_from_slice(initial);
        if let Some(old) = s.buffers.insert(id, Buf { cpu, gl: gl_buf }) {
            if let Some(o) = old.gl {
                s.gl.delete_buffer(Some(&o));
            }
        }
    }

    fn destroy_buffer(&mut self, id: BufferId) {
        let mut s = self.st.borrow_mut();
        if let Some(b) = s.buffers.remove(&id) {
            if let Some(g) = b.gl {
                s.gl.delete_buffer(Some(&g));
            }
        }
    }

    fn create_pipeline(&mut self, desc: &PipelineDesc) -> PipelineId {
        match self.try_create_pipeline(desc) {
            Ok(id) => id,
            Err(e) => {
                web_sys::console::error_1(&format!("webgl2 pipeline {}: {e}", desc.label).into());
                // Keep ids stable: register an empty slot that draws nothing.
                let mut s = self.st.borrow_mut();
                s.pipelines.push(Pipeline {
                    desc: *desc,
                    program: None,
                    vao: None,
                });
                PipelineId(s.pipelines.len() as u32 - 1)
            }
        }
    }

    fn draw(&mut self, clear_rgba: [f32; 4], calls: &[DrawCall]) {
        let mut s = self.st.borrow_mut();
        s.last = Some((clear_rgba, calls.to_vec()));
        s.draw_now(clear_rgba, calls);
    }

    fn is_lost(&self) -> bool {
        self.st.borrow().lost
    }

    #[cfg(feature = "debug-tools")]
    fn read_pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        let s = self.st.borrow();
        if s.lost || x >= s.size.0 || y >= s.size.1 {
            return None;
        }
        let mut px = [0u8; 4];
        s.gl.read_pixels_with_opt_u8_array(
            x as i32,
            (s.size.1 - 1 - y) as i32, // GL reads from the bottom
            1,
            1,
            Gl::RGBA,
            Gl::UNSIGNED_BYTE,
            Some(&mut px),
        )
        .ok()?;
        Some(px)
    }

    #[cfg(feature = "debug-tools")]
    fn finish(&self) -> Option<js_sys::Promise> {
        let s = self.st.borrow();
        s.gl.finish();
        // finish() alone can return before a software/remote GPU is done: reading a pixel forces completion.
        let mut px = [0u8; 4];
        let _ = s.gl.read_pixels_with_opt_u8_array(
            0,
            0,
            1,
            1,
            Gl::RGBA,
            Gl::UNSIGNED_BYTE,
            Some(&mut px),
        );
        None
    }

    fn destroy(&mut self) {
        let mut s = self.st.borrow_mut();
        if s.destroyed {
            return;
        }
        s.destroyed = true;
        if let Some(t) = s.lose_timer.take() {
            clear_timeout(t);
        }
        s.timer_cb = None;
        for (name, cb) in std::mem::take(&mut s.listeners) {
            let _ = s
                .canvas
                .remove_event_listener_with_callback(name, cb.as_ref().unchecked_ref());
        }
        if !s.lost {
            for b in s.buffers.values() {
                if let Some(g) = &b.gl {
                    s.gl.delete_buffer(Some(g));
                }
            }
            for p in &s.pipelines {
                if let Some(pr) = &p.program {
                    s.gl.delete_program(Some(pr));
                }
                if let Some(v) = &p.vao {
                    s.gl.delete_vertex_array(Some(v));
                }
            }
            if let Some(u) = &s.ubo {
                s.gl.delete_buffer(Some(u));
            }
        }
        s.buffers.clear();
        s.pipelines.clear();
        s.last = None;
        // Release the context so browsers don't warn "Too many active WebGL contexts".
        // (Called through Reflect: the extension object is not `instanceof` any global web-sys can check.)
        if let Ok(Some(ext)) = s.gl.get_extension("WEBGL_lose_context") {
            if let Ok(f) = js_sys::Reflect::get(&ext, &"loseContext".into()) {
                if let Some(f) = f.dyn_ref::<js_sys::Function>() {
                    let _ = f.call0(&ext);
                }
            }
        }
    }
}
