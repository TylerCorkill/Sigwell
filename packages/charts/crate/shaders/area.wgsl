// Primitive L, area: triangle strip down to the baseline, 2 vertices per point (top, bottom).
// GLSL twin: area.vert.glsl / area.frag.glsl. Uniform block convention: crate/src/prim/uniforms.rs.
struct U { v: array<vec4<f32>, 4> };
@group(0) @binding(0) var<uniform> u: U;

@vertex
fn vs_main(@location(0) p: vec2<f32>, @location(1) top: f32) -> @builtin(position) vec4<f32> {
  let d = u.v[0];
  let plot = u.v[1];
  let is_log = (u32(u.v[2].w) & 1u) != 0u;
  var baseline = clamp(0.0, min(d.z, d.w), max(d.z, d.w));
  if (is_log) {
    baseline = d.z;
  }
  var y = baseline;
  let missing = abs(p.y) > 1.0e38 || (is_log && p.y <= 0.0);
  if (top > 0.5 && !missing) {
    y = p.y;
    if (is_log) {
      y = log2(p.y) * 0.30102999566;
    }
  }
  let tx = (p.x - d.x) / (d.y - d.x);
  let ty = (y - d.z) / (d.w - d.z);
  let px = plot.x + tx * plot.z;
  let py = plot.y + (1.0 - ty) * plot.w;
  let cv = u.v[2];
  return vec4<f32>(px / cv.x * 2.0 - 1.0, 1.0 - py / cv.y * 2.0, 0.0, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return u.v[3];
}
