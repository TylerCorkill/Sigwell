// Test pattern: one rect as a 4-vertex triangle strip, corners from vertex_index.
// Uniforms: v[0] = (x0, y0, x1, y1) in clip space, v[1] = (r, g, b, a) premultiplied.
struct U { v: array<vec4<f32>, 4> };
@group(0) @binding(0) var<uniform> u: U;

@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let r = u.v[0];
  let x = select(r.x, r.z, (i & 1u) == 1u);
  let y = select(r.y, r.w, (i & 2u) == 2u);
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return u.v[1];
}
