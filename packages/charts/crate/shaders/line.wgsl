// Primitive L, line: instanced segments with round caps (capsule SDF). GLSL twin: line.vert.glsl / line.frag.glsl.
// Uniform block convention: crate/src/prim/uniforms.rs.
// Instance i reads point i (p0) and point i + 1 (p1) from the same buffer bound twice (offset 0 and 8).
struct U { v: array<vec4<f32>, 4> };
@group(0) @binding(0) var<uniform> u: U;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat) p0: vec2<f32>,
  @location(1) @interpolate(flat) p1: vec2<f32>,
  @location(2) px: vec2<f32>,
};

fn is_missing(y: f32, is_log: bool) -> bool {
  return abs(y) > 1.0e38 || (is_log && y <= 0.0);
}

fn to_px(p: vec2<f32>, is_log: bool) -> vec2<f32> {
  let d = u.v[0];
  let plot = u.v[1];
  var y = p.y;
  if (is_log) {
    y = log2(y) * 0.30102999566;
  }
  let tx = (p.x - d.x) / (d.y - d.x);
  let ty = (y - d.z) / (d.w - d.z);
  return vec2<f32>(plot.x + tx * plot.z, plot.y + (1.0 - ty) * plot.w);
}

@vertex
fn vs_main(
  @builtin(vertex_index) i: u32,
  @location(0) a0: vec2<f32>,
  @location(1) a1: vec2<f32>,
) -> VOut {
  var o: VOut;
  let flags = u32(u.v[2].w);
  let is_log = (flags & 1u) != 0u;
  if (is_missing(a0.y, is_log) || is_missing(a1.y, is_log)) {
    o.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    o.p0 = vec2<f32>(0.0);
    o.p1 = vec2<f32>(0.0);
    o.px = vec2<f32>(0.0);
    return o;
  }
  let p0 = to_px(a0, is_log);
  let p1 = to_px(a1, is_log);
  let ext = u.v[2].z * 0.5 + 1.0;
  let d = p1 - p0;
  let len = length(d);
  var dir = vec2<f32>(1.0, 0.0);
  if (len > 1.0e-4) {
    dir = d / len;
  }
  let n = vec2<f32>(-dir.y, dir.x);
  var base = p0 - dir * ext;
  if ((i & 2u) != 0u) {
    base = p1 + dir * ext;
  }
  var side = -1.0;
  if ((i & 1u) != 0u) {
    side = 1.0;
  }
  let px = base + n * (ext * side);
  let cv = u.v[2];
  o.pos = vec4<f32>(px.x / cv.x * 2.0 - 1.0, 1.0 - px.y / cv.y * 2.0, 0.0, 1.0);
  o.p0 = p0;
  o.p1 = p1;
  o.px = px;
  return o;
}

@fragment
fn fs_main(fin: VOut) -> @location(0) vec4<f32> {
  let flags = u32(u.v[2].w);
  let ba = fin.p1 - fin.p0;
  let pa = fin.px - fin.p0;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0e-6), 0.0, 1.0);
  let dist = length(pa - ba * h);
  let alpha = clamp(u.v[2].z * 0.5 - dist + 0.5, 0.0, 1.0);
  if (alpha <= 0.0) {
    discard;
  }
  if ((flags & 4u) != 0u) {
    let dpr = fract(u.v[2].w) * 16.0;
    if (fract(fin.px.x / (4.0 * dpr * 2.0)) >= 0.5) {
      discard;
    }
  }
  var col = u.v[3];
  if ((flags & 2u) != 0u) {
    col = col * 0.25;
  }
  return col * alpha;
}
