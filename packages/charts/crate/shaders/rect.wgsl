// Primitive R, rect: one instance per rectangle, 4-vertex triangle strip. GLSL twin: rect.vert.glsl / rect.frag.glsl.
// Uniform block convention: crate/src/prim/uniforms.rs. v[0] domain (x relative to origin), v[1] plot rect (px),
// v[2] = (canvas w, canvas h, 0, flags), v[3] = (highlighted series or -1, 0, 0, 0).
// Flags: bit0 log value axis (y), bit1 something is highlighted. bit2 (dashed) stays 0.
// Instance layout (stride 24): x0, x1, y0, y1 (f32 x4), colour unorm8x4, series f32.
struct U { v: array<vec4<f32>, 4> };
@group(0) @binding(0) var<uniform> u: U;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat) color: vec4<f32>,
};

fn x_px(x: f32) -> f32 {
  let d = u.v[0];
  let plot = u.v[1];
  return plot.x + (x - d.x) / (d.y - d.x) * plot.z;
}

fn y_px(y: f32, is_log: bool) -> f32 {
  let d = u.v[0];
  let plot = u.v[1];
  var v = y;
  if (is_log) {
    if (y <= 0.0) {
      v = d.z;
    } else {
      v = max(log2(y) * 0.30102999566, d.z);
    }
  }
  let ty = (v - d.z) / (d.w - d.z);
  return plot.y + (1.0 - ty) * plot.w;
}

fn snap(v: f32) -> f32 {
  return floor(v + 0.5);
}

@vertex
fn vs_main(
  @builtin(vertex_index) i: u32,
  @location(0) r: vec4<f32>,
  @location(1) col: vec4<f32>,
  @location(2) series: f32,
) -> VOut {
  let flags = u32(u.v[2].w);
  let is_log = (flags & 1u) != 0u;

  // Horizontal: snap both edges; a rect narrower than 1 px becomes 1 px wide, centred on the original centre.
  let xa = x_px(r.x);
  let xb = x_px(r.y);
  var left = snap(min(xa, xb));
  var right = snap(max(xa, xb));
  if (right - left < 1.0) {
    left = snap((xa + xb) * 0.5 - 0.5);
    right = left + 1.0;
  }

  // Vertical: y0 is the baseline end. Below 1 px the rect grows from y0 towards y1.
  let ya = y_px(r.z, is_log);
  let yb = y_px(r.w, is_log);
  var top = snap(min(ya, yb));
  var bottom = snap(max(ya, yb));
  if (bottom - top < 1.0) {
    if (ya >= yb) {
      bottom = snap(ya);
      top = bottom - 1.0;
    } else {
      top = snap(ya);
      bottom = top + 1.0;
    }
  }

  let px = vec2<f32>(select(left, right, (i & 1u) == 1u), select(top, bottom, (i & 2u) == 2u));
  let cv = u.v[2];
  var o: VOut;
  o.pos = vec4<f32>(px.x / cv.x * 2.0 - 1.0, 1.0 - px.y / cv.y * 2.0, 0.0, 1.0);
  var a = col.a;
  if ((flags & 2u) != 0u && abs(series - u.v[3].x) > 0.5) {
    a = a * 0.25;
  }
  o.color = vec4<f32>(col.rgb * a, a);
  return o;
}

@fragment
fn fs_main(fin: VOut) -> @location(0) vec4<f32> {
  return fin.color;
}
