//! GPU backend abstraction. Two implementations written directly on `web-sys`:
//! `webgpu` and `webgl2`. The TS wrapper owns the fallback order (see `src/loader.ts`);
//! Rust tries exactly one backend per `create_renderer` call.

pub mod webgl2;
pub mod webgpu;

use wasm_bindgen::JsValue;

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum BackendKind {
    WebGpu,
    WebGl2,
}

impl BackendKind {
    pub fn as_str(self) -> &'static str {
        match self {
            BackendKind::WebGpu => "webgpu",
            BackendKind::WebGl2 => "webgl2",
        }
    }
}

/// Allocated by `Renderer::alloc_buffer_id()`, monotonically increasing.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub struct BufferId(pub u32);
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub struct PipelineId(pub u32);

/// Only vertex buffers (per-vertex or per-instance is decided by the attribute's `StepMode`).
/// No index buffers, no textures, no storage buffers.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum BufferUsage {
    Vertex,
}
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum VertexFormat {
    F32,
    F32x2,
    F32x4,
    U32,
    Unorm8x4,
}
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum StepMode {
    Vertex,
    Instance,
}
#[derive(Copy, Clone, Debug)]
pub struct VertexAttr {
    pub location: u32,
    pub format: VertexFormat,
    pub offset: u32,
}
#[derive(Copy, Clone, Debug)]
pub struct VertexBufferLayout {
    pub slot: u32,
    pub stride: u32,
    pub step: StepMode,
    pub attrs: &'static [VertexAttr],
}
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Topology {
    TriangleList,
    TriangleStrip,
}
#[derive(Copy, Clone, Debug)]
pub struct PipelineDesc {
    pub label: &'static str,
    /// Entry points `vs_main` / `fs_main`.
    pub wgsl: &'static str,
    /// `#version 300 es`
    pub glsl_vert: &'static str,
    pub glsl_frag: &'static str,
    /// May be empty (test rect).
    pub buffers: &'static [VertexBufferLayout],
    pub topology: Topology,
}
#[derive(Clone, Debug)]
pub struct DrawCall {
    pub pipeline: PipelineId,
    /// (slot, buffer, offset in bytes). No `first_instance`: WebGL2 has no base-instance
    /// without an extension, so primitives use buffer offsets instead.
    pub buffers: Vec<(u32, BufferId, u64)>,
    /// One 64-byte uniform block = 4 x vec4<f32>. The meaning is per pipeline.
    pub uniforms: [f32; 16],
    pub vertex_count: u32,
    pub instance_count: u32,
    /// `[x, y, w, h]` in drawing-buffer pixels, **y from the top** (T24). `None` = the whole canvas.
    /// The WebGL2 backend flips it (`gl.scissor(x, canvas_h - (y + h), w, h)`).
    pub scissor: Option<[u32; 4]>,
}

pub trait Backend {
    fn kind(&self) -> BackendKind;
    /// Physical pixel size of the drawing buffer.
    fn resize(&mut self, width_px: u32, height_px: u32);
    /// Upload or replace a named GPU buffer (vertex/instance data). Primitives (T24/T25) call this.
    fn write_buffer(&mut self, id: BufferId, bytes: &[u8], usage: BufferUsage);
    /// Write `bytes` at `offset_bytes` into an existing buffer without reallocating (T24 live append).
    fn write_buffer_range(&mut self, id: BufferId, offset_bytes: u64, bytes: &[u8]);
    /// Allocate `capacity` bytes (zero-filled) for `id` and write `initial` at offset 0 (T24: point buffers keep
    /// spare capacity so live appends are `write_buffer_range` calls). Replaces an existing buffer with that id.
    fn alloc_buffer(&mut self, id: BufferId, capacity: usize, initial: &[u8]);
    fn destroy_buffer(&mut self, id: BufferId);
    /// Build a pipeline from a (WGSL | GLSL ES 3.00 vertex+fragment) pair registered by a primitive.
    fn create_pipeline(&mut self, desc: &PipelineDesc) -> PipelineId;
    /// One frame: clear to `clear_rgba`, then run every draw call in order. Instanced draws only.
    /// Blending is hard-wired: premultiplied-alpha source-over.
    fn draw(&mut self, clear_rgba: [f32; 4], calls: &[DrawCall]);
    fn is_lost(&self) -> bool;
    /// debug-tools: RGBA of one drawing-buffer pixel, y from the top. WebGL2 only (`None` elsewhere).
    #[cfg(feature = "debug-tools")]
    fn read_pixel(&self, _x: u32, _y: u32) -> Option<[u8; 4]> {
        None
    }
    /// debug-tools: block until submitted work is done. WebGL2 calls `gl.finish()` and returns `None`;
    /// WebGPU returns `queue.onSubmittedWorkDone()`.
    #[cfg(feature = "debug-tools")]
    fn finish(&self) -> Option<js_sys::Promise> {
        None
    }
    /// Free every GPU buffer/pipeline and drop the context. Added to the ticket's trait: `Renderer::destroy` needs it.
    fn destroy(&mut self);
}

/// Calls `on_event({ type, backend })`.
pub fn emit_event(on_event: &js_sys::Function, ty: &str, backend: BackendKind) {
    let obj = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&obj, &"type".into(), &ty.into());
    let _ = js_sys::Reflect::set(&obj, &"backend".into(), &backend.as_str().into());
    if let Err(e) = on_event.call1(&JsValue::NULL, &obj) {
        web_sys::console::error_1(&e);
    }
}

/// Pads to a multiple of 4 bytes (WebGPU buffer writes require it).
pub(crate) fn pad4(bytes: &[u8]) -> Vec<u8> {
    let mut v = bytes.to_vec();
    while v.len() % 4 != 0 {
        v.push(0);
    }
    v
}

/// `setTimeout`, used only for the 2 s WebGPU adapter timeout and the 5 s WebGL restore timeout.
pub(crate) fn set_timeout(cb: &js_sys::Function, ms: i32) -> i32 {
    web_sys::window()
        .and_then(|w| {
            w.set_timeout_with_callback_and_timeout_and_arguments_0(cb, ms)
                .ok()
        })
        .unwrap_or(0)
}

pub(crate) fn clear_timeout(id: i32) {
    if let Some(w) = web_sys::window() {
        w.clear_timeout_with_handle(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pad4_rounds_up() {
        assert_eq!(pad4(&[1, 2, 3]), vec![1, 2, 3, 0]);
        assert_eq!(pad4(&[1, 2, 3, 4]), vec![1, 2, 3, 4]);
        assert!(pad4(&[]).is_empty());
    }

    #[test]
    fn backend_names() {
        assert_eq!(BackendKind::WebGpu.as_str(), "webgpu");
        assert_eq!(BackendKind::WebGl2.as_str(), "webgl2");
    }
}
