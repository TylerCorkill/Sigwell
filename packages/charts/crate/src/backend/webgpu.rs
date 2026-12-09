//! WebGPU backend on raw `web-sys` types. No compute, no textures, no storage buffers.
//!
//! Every pipeline shares one bind group layout: group 0, binding 0, a 64-byte uniform buffer
//! with a dynamic offset (one 256-byte slot per draw call, so each call keeps its own uniforms).

use super::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{JsFuture, spawn_local};
use web_sys::*;

fn ok<T>(r: Result<T, JsValue>) -> T {
    r.unwrap_or_else(|e| wasm_bindgen::throw_val(e))
}

fn nullable<T: wasm_bindgen::JsGeneric>(v: T) -> js_sys::JsNullable<T> {
    js_sys::JsNullable::wrap(v)
}

const ADAPTER_TIMEOUT_MS: i32 = 2000;
const UNIFORM_SLOT: u64 = 256; // minUniformBufferOffsetAlignment upper bound
const UNIFORM_SIZE: u32 = 64;

struct Pipe {
    desc: PipelineDesc,
    pipeline: Option<GpuRenderPipeline>,
}

struct Buf {
    cpu: Vec<u8>,
    gpu: GpuBuffer,
}

struct DeviceObjects {
    bgl: GpuBindGroupLayout,
    layout: GpuPipelineLayout,
}

struct State {
    gpu: Gpu,
    device: GpuDevice,
    ctx: GpuCanvasContext,
    canvas: HtmlCanvasElement,
    format: GpuTextureFormat,
    objs: DeviceObjects,
    uniform_buf: GpuBuffer,
    uniform_cap: usize,
    bind_group: GpuBindGroup,
    pipelines: Vec<Pipe>,
    buffers: HashMap<BufferId, Buf>,
    last: Option<([f32; 4], Vec<DrawCall>)>,
    lost: bool,
    destroyed: bool,
    on_event: js_sys::Function,
}

pub struct WebGpuBackend {
    st: Rc<RefCell<State>>,
}

fn unavailable() -> JsValue {
    JsValue::from_str("webgpu-unavailable")
}

fn ctx_failed() -> JsValue {
    JsValue::from_str("webgpu-context-failed")
}

/// Await `p`, but give up after `ms` (the timer resolves a second promise; `Promise.race` picks).
async fn with_timeout(p: js_sys::Promise, ms: i32) -> Option<JsValue> {
    let timer = Rc::new(Cell::new(0));
    let t = timer.clone();
    let timeout = js_sys::Promise::new(&mut move |resolve, _reject| {
        t.set(set_timeout(&resolve, ms));
    });
    let race = js_sys::Promise::race(&js_sys::Array::of2(&p, &timeout));
    let out = JsFuture::from(race).await.ok();
    clear_timeout(timer.get());
    out.filter(|v| !v.is_null() && !v.is_undefined())
}

/// navigator.gpu (None when missing).
fn navigator_gpu() -> Option<Gpu> {
    let nav = web_sys::window()?.navigator();
    let g = js_sys::Reflect::get(&nav, &"gpu".into()).ok()?;
    if g.is_undefined() || g.is_null() {
        return None;
    }
    g.dyn_into::<Gpu>().ok()
}

async fn request_device(gpu: &Gpu) -> Result<GpuDevice, JsValue> {
    let opts = GpuRequestAdapterOptions::new();
    opts.set_power_preference(GpuPowerPreference::LowPower);
    let adapter = with_timeout(
        gpu.request_adapter_with_options(&opts).unchecked_into(),
        ADAPTER_TIMEOUT_MS,
    )
    .await
    .and_then(|v| v.dyn_into::<GpuAdapter>().ok())
    .ok_or_else(unavailable)?;
    let dev = JsFuture::from(adapter.request_device())
        .await
        .map_err(|_| unavailable())?;
    dev.dyn_into::<GpuDevice>().map_err(|_| unavailable())
}

fn make_device_objects(device: &GpuDevice) -> DeviceObjects {
    let buffer_layout = GpuBufferBindingLayout::new();
    buffer_layout.set_type(GpuBufferBindingType::Uniform);
    buffer_layout.set_has_dynamic_offset(true);
    buffer_layout.set_min_binding_size(UNIFORM_SIZE);
    let entry =
        GpuBindGroupLayoutEntry::new(0, gpu_shader_stage::VERTEX | gpu_shader_stage::FRAGMENT);
    entry.set_buffer(&buffer_layout);
    let bgl = ok(device.create_bind_group_layout(&GpuBindGroupLayoutDescriptor::new(&[entry])));
    let layout =
        device.create_pipeline_layout(&GpuPipelineLayoutDescriptor::new(&[nullable(bgl.clone())]));
    DeviceObjects { bgl, layout }
}

fn make_uniforms(
    device: &GpuDevice,
    bgl: &GpuBindGroupLayout,
    calls: usize,
) -> (GpuBuffer, GpuBindGroup) {
    let size = (calls.max(1) as u64 * UNIFORM_SLOT) as f64;
    let buf = ok(device.create_buffer(&GpuBufferDescriptor::new_with_f64(
        size,
        gpu_buffer_usage::UNIFORM | gpu_buffer_usage::COPY_DST,
    )));
    let binding = GpuBufferBinding::new(&buf);
    binding.set_size(UNIFORM_SIZE);
    let entry = GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &binding);
    let bg = device.create_bind_group(&GpuBindGroupDescriptor::new(&[entry], bgl));
    (buf, bg)
}

fn vertex_format(f: VertexFormat) -> GpuVertexFormat {
    match f {
        VertexFormat::F32 => GpuVertexFormat::Float32,
        VertexFormat::F32x2 => GpuVertexFormat::Float32x2,
        VertexFormat::F32x4 => GpuVertexFormat::Float32x4,
        VertexFormat::U32 => GpuVertexFormat::Uint32,
        VertexFormat::Unorm8x4 => GpuVertexFormat::Unorm8x4,
    }
}

fn make_pipeline(
    device: &GpuDevice,
    layout: &GpuPipelineLayout,
    format: GpuTextureFormat,
    desc: &PipelineDesc,
) -> GpuRenderPipeline {
    let module = device.create_shader_module(&GpuShaderModuleDescriptor::new(desc.wgsl));

    let mut buffers = Vec::new();
    for l in desc.buffers {
        let attrs: Vec<GpuVertexAttribute> = l
            .attrs
            .iter()
            .map(|a| GpuVertexAttribute::new(vertex_format(a.format), a.offset, a.location))
            .collect();
        let bl = GpuVertexBufferLayout::new(l.stride, &attrs);
        bl.set_step_mode(match l.step {
            StepMode::Vertex => GpuVertexStepMode::Vertex,
            StepMode::Instance => GpuVertexStepMode::Instance,
        });
        buffers.push(nullable(bl));
    }
    let vertex = GpuVertexState::new(&module);
    vertex.set_entry_point("vs_main");
    vertex.set_buffers(&buffers);

    // Premultiplied-alpha source-over, colour and alpha.
    let blend_c = GpuBlendComponent::new();
    blend_c.set_src_factor(GpuBlendFactor::One);
    blend_c.set_dst_factor(GpuBlendFactor::OneMinusSrcAlpha);
    blend_c.set_operation(GpuBlendOperation::Add);
    let blend = GpuBlendState::new(&blend_c, &blend_c);
    let target = GpuColorTargetState::new(format);
    target.set_blend(&blend);
    let fragment = GpuFragmentState::new(&module, &[nullable(target)]);
    fragment.set_entry_point("fs_main");

    let primitive = GpuPrimitiveState::new();
    primitive.set_topology(match desc.topology {
        Topology::TriangleList => GpuPrimitiveTopology::TriangleList,
        Topology::TriangleStrip => GpuPrimitiveTopology::TriangleStrip,
    });

    let d = GpuRenderPipelineDescriptor::new(layout, &vertex);
    d.set_label(desc.label);
    d.set_fragment(&fragment);
    d.set_primitive(&primitive);
    // sampleCount = 1 is the WebGPU default.
    ok(device.create_render_pipeline(&d))
}

fn make_gpu_buffer(device: &GpuDevice, cpu: &[u8]) -> GpuBuffer {
    let buf = ok(device.create_buffer(&GpuBufferDescriptor::new(
        cpu.len().max(4) as u32,
        gpu_buffer_usage::VERTEX | gpu_buffer_usage::COPY_DST,
    )));
    if !cpu.is_empty() {
        let _ = device
            .queue()
            .write_buffer_with_u32_and_u8_slice(&buf, 0, cpu);
    }
    buf
}

impl State {
    fn configure(&self) -> Result<(), JsValue> {
        let cfg = GpuCanvasConfiguration::new(&self.device, self.format);
        cfg.set_alpha_mode(GpuCanvasAlphaMode::Premultiplied);
        self.ctx.configure(&cfg).map_err(|_| ctx_failed())
    }

    fn draw_now(&mut self, clear: [f32; 4], calls: &[DrawCall]) {
        if self.lost || self.destroyed {
            return;
        }
        if calls.len() > self.uniform_cap {
            self.uniform_buf.destroy();
            let (b, bg) = make_uniforms(&self.device, &self.objs.bgl, calls.len());
            self.uniform_buf = b;
            self.bind_group = bg;
            self.uniform_cap = calls.len();
        }
        if !calls.is_empty() {
            let mut bytes = vec![0u8; calls.len() * UNIFORM_SLOT as usize];
            for (i, c) in calls.iter().enumerate() {
                let o = i * UNIFORM_SLOT as usize;
                bytes[o..o + 64].copy_from_slice(bytemuck::cast_slice(&c.uniforms));
            }
            let _ = self.device.queue().write_buffer_with_u32_and_u8_slice(
                &self.uniform_buf,
                0,
                &bytes,
            );
        }

        let view = self
            .ctx
            .get_current_texture()
            .ok()
            .and_then(|t| t.create_view().ok());
        let Some(view) = view else { return };
        let encoder = self.device.create_command_encoder();
        let color = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
            GpuLoadOp::Clear,
            GpuStoreOp::Store,
            &view,
        );
        color.set_clear_value(&clear.map(|c| js_sys::Number::from(c as f64)));
        let pass =
            match encoder.begin_render_pass(&GpuRenderPassDescriptor::new(&[nullable(color)])) {
                Ok(p) => p,
                Err(_) => return,
            };
        let (target_w, target_h) = (self.canvas.width(), self.canvas.height());
        for (i, c) in calls.iter().enumerate() {
            let Some(Some(pipe)) = self
                .pipelines
                .get(c.pipeline.0 as usize)
                .map(|p| &p.pipeline)
            else {
                continue;
            };
            pass.set_pipeline(pipe);
            match c.scissor {
                Some([x, y, w, h]) => pass.set_scissor_rect(x, y, w, h),
                None => pass.set_scissor_rect(0, 0, target_w, target_h),
            }
            let _ = pass.set_bind_group_with_u32_slice_and_f64_and_dynamic_offsets_data_length(
                0,
                Some(&self.bind_group),
                &[(i as u64 * UNIFORM_SLOT) as u32],
                0.0,
                1,
            );
            for (slot, id, offset) in &c.buffers {
                if let Some(b) = self.buffers.get(id) {
                    let _ = pass.set_vertex_buffer_with_f64(*slot, Some(&b.gpu), *offset as f64);
                }
            }
            pass.draw_with_instance_count(c.vertex_count, c.instance_count.max(1));
        }
        pass.end();
        self.device.queue().submit(&[encoder.finish()]);
    }

    /// Recreate device-bound objects on a new device from descriptors and CPU copies.
    fn rebuild(&mut self, device: GpuDevice) {
        self.device = device;
        self.objs = make_device_objects(&self.device);
        let (b, bg) = make_uniforms(&self.device, &self.objs.bgl, self.uniform_cap.max(1));
        self.uniform_buf = b;
        self.bind_group = bg;
        for p in &mut self.pipelines {
            p.pipeline = Some(make_pipeline(
                &self.device,
                &self.objs.layout,
                self.format,
                &p.desc,
            ));
        }
        let device = self.device.clone();
        for b in self.buffers.values_mut() {
            b.gpu = make_gpu_buffer(&device, &b.cpu);
        }
    }
}

/// Watch `device.lost`; on loss request a new device once and rebuild, else report `fatal-lost`.
fn watch_lost(st: &Rc<RefCell<State>>, device: GpuDevice) {
    let st = st.clone();
    spawn_local(async move {
        let info = JsFuture::from(device.lost()).await;
        if st.borrow().destroyed {
            return;
        }
        // device.destroy() (our own teardown) reports reason "destroyed".
        if let Ok(i) = info {
            if let Ok(i) = i.dyn_into::<GpuDeviceLostInfo>() {
                if i.reason() == GpuDeviceLostReason::Destroyed {
                    return;
                }
            }
        }
        st.borrow_mut().lost = true;
        let gpu = st.borrow().gpu.clone();
        let on_event = st.borrow().on_event.clone();
        match request_device(&gpu).await {
            Ok(dev) if !st.borrow().destroyed => {
                {
                    let mut s = st.borrow_mut();
                    s.rebuild(dev.clone());
                    if s.configure().is_err() {
                        drop(s);
                        emit_event(&on_event, "fatal-lost", BackendKind::WebGpu);
                        return;
                    }
                    s.lost = false;
                    if let Some((clear, calls)) = s.last.clone() {
                        s.draw_now(clear, &calls);
                    }
                }
                watch_lost(&st, dev);
                emit_event(&on_event, "recovered", BackendKind::WebGpu);
            }
            Ok(_) => {}
            Err(_) => emit_event(&on_event, "fatal-lost", BackendKind::WebGpu),
        }
    });
}

impl WebGpuBackend {
    /// Errors: `webgpu-unavailable` (canvas untouched), `webgpu-context-failed`.
    pub async fn new(
        canvas: &HtmlCanvasElement,
        on_event: js_sys::Function,
    ) -> Result<Self, JsValue> {
        let gpu = navigator_gpu().ok_or_else(unavailable)?;
        let device = request_device(&gpu).await?;
        let ctx = canvas
            .get_context("webgpu")
            .ok()
            .flatten()
            .and_then(|o| o.dyn_into::<GpuCanvasContext>().ok())
            .ok_or_else(|| {
                device.destroy();
                ctx_failed()
            })?;
        let format = gpu.get_preferred_canvas_format();
        let objs = make_device_objects(&device);
        let (uniform_buf, bind_group) = make_uniforms(&device, &objs.bgl, 1);
        let st = Rc::new(RefCell::new(State {
            gpu,
            device: device.clone(),
            ctx,
            canvas: canvas.clone(),
            format,
            objs,
            uniform_buf,
            uniform_cap: 1,
            bind_group,
            pipelines: Vec::new(),
            buffers: HashMap::new(),
            last: None,
            lost: false,
            destroyed: false,
            on_event,
        }));
        if let Err(e) = st.borrow().configure() {
            device.destroy();
            return Err(e);
        }
        watch_lost(&st, device);
        Ok(Self { st })
    }

    /// Run `f` (which creates pipelines) inside a validation error scope; `Err(webgpu-context-failed)`
    /// when the GPU reports a validation error (pipeline creation errors are asynchronous in WebGPU).
    pub async fn validated<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> Result<T, JsValue> {
        let device = self.st.borrow().device.clone();
        device.push_error_scope(GpuErrorFilter::Validation);
        let out = f(self);
        let err = JsFuture::from(device.pop_error_scope())
            .await
            .map_err(|_| ctx_failed())?;
        if err.is_null() || err.is_undefined() {
            Ok(out)
        } else {
            if let Ok(e) = err.dyn_into::<GpuError>() {
                web_sys::console::error_1(&e.message().into());
            }
            Err(ctx_failed())
        }
    }
}

impl Backend for WebGpuBackend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebGpu
    }

    fn resize(&mut self, width_px: u32, height_px: u32) {
        let s = self.st.borrow();
        s.canvas.set_width(width_px);
        s.canvas.set_height(height_px);
    }

    fn write_buffer(&mut self, id: BufferId, bytes: &[u8], _usage: BufferUsage) {
        let mut s = self.st.borrow_mut();
        let cpu = pad4(bytes);
        let gpu = make_gpu_buffer(&s.device, &cpu);
        if let Some(old) = s.buffers.insert(id, Buf { cpu, gpu }) {
            old.gpu.destroy();
        }
    }

    fn write_buffer_range(&mut self, id: BufferId, offset_bytes: u64, bytes: &[u8]) {
        let mut s = self.st.borrow_mut();
        let device = s.device.clone();
        let lost = s.lost;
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
        if !lost {
            // WebGPU writes must be 4-byte aligned in offset and size: write the covering aligned span.
            let a0 = start & !3;
            let a1 = ((end + 3) & !3).min(b.cpu.len());
            let _ = device.queue().write_buffer_with_f64_and_u8_slice(
                &b.gpu,
                a0 as f64,
                &b.cpu[a0..a1],
            );
        }
    }

    fn alloc_buffer(&mut self, id: BufferId, capacity: usize, initial: &[u8]) {
        let mut s = self.st.borrow_mut();
        let mut cpu = vec![0u8; (capacity + 3) & !3];
        cpu[..initial.len()].copy_from_slice(initial);
        // Only the initial span goes over the wire; the rest of a fresh GPU buffer is already zero.
        let buf = ok(s.device.create_buffer(&GpuBufferDescriptor::new(
            cpu.len().max(4) as u32,
            gpu_buffer_usage::VERTEX | gpu_buffer_usage::COPY_DST,
        )));
        let n = (initial.len() + 3) & !3;
        if n > 0 {
            let _ = s
                .device
                .queue()
                .write_buffer_with_u32_and_u8_slice(&buf, 0, &cpu[..n]);
        }
        if let Some(old) = s.buffers.insert(id, Buf { cpu, gpu: buf }) {
            old.gpu.destroy();
        }
    }

    fn destroy_buffer(&mut self, id: BufferId) {
        if let Some(b) = self.st.borrow_mut().buffers.remove(&id) {
            b.gpu.destroy();
        }
    }

    fn create_pipeline(&mut self, desc: &PipelineDesc) -> PipelineId {
        let mut s = self.st.borrow_mut();
        let p = make_pipeline(&s.device, &s.objs.layout, s.format, desc);
        s.pipelines.push(Pipe {
            desc: *desc,
            pipeline: Some(p),
        });
        PipelineId(s.pipelines.len() as u32 - 1)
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
    fn finish(&self) -> Option<js_sys::Promise> {
        Some(
            self.st
                .borrow()
                .device
                .queue()
                .on_submitted_work_done()
                .unchecked_into(),
        )
    }

    fn destroy(&mut self) {
        let mut s = self.st.borrow_mut();
        if s.destroyed {
            return;
        }
        s.destroyed = true;
        for b in s.buffers.values() {
            b.gpu.destroy();
        }
        s.buffers.clear();
        s.pipelines.clear();
        s.last = None;
        s.uniform_buf.destroy();
        s.ctx.unconfigure();
        s.device.destroy();
    }
}
