#version 300 es
// GLSL twin of line.wgsl (same maths). Uniform block convention: crate/src/prim/uniforms.rs.
layout(std140) uniform U { vec4 v[4]; };
layout(location = 0) in vec2 a0;
layout(location = 1) in vec2 a1;
flat out vec2 f_p0;
flat out vec2 f_p1;
out vec2 f_px;

bool is_missing(float y, bool is_log) {
  return abs(y) > 1.0e38 || (is_log && y <= 0.0);
}

vec2 to_px(vec2 p, bool is_log) {
  vec4 d = v[0];
  vec4 plot = v[1];
  float y = p.y;
  if (is_log) {
    y = log2(y) * 0.30102999566;
  }
  float tx = (p.x - d.x) / (d.y - d.x);
  float ty = (y - d.z) / (d.w - d.z);
  return vec2(plot.x + tx * plot.z, plot.y + (1.0 - ty) * plot.w);
}

void main() {
  uint flags = uint(v[2].w);
  bool is_log = (flags & 1u) != 0u;
  if (is_missing(a0.y, is_log) || is_missing(a1.y, is_log)) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    f_p0 = vec2(0.0);
    f_p1 = vec2(0.0);
    f_px = vec2(0.0);
    return;
  }
  vec2 p0 = to_px(a0, is_log);
  vec2 p1 = to_px(a1, is_log);
  float ext = v[2].z * 0.5 + 1.0;
  vec2 d = p1 - p0;
  float len = length(d);
  vec2 dir = vec2(1.0, 0.0);
  if (len > 1.0e-4) {
    dir = d / len;
  }
  vec2 n = vec2(-dir.y, dir.x);
  vec2 base = ((gl_VertexID & 2) != 0) ? (p1 + dir * ext) : (p0 - dir * ext);
  float side = ((gl_VertexID & 1) != 0) ? 1.0 : -1.0;
  vec2 px = base + n * (ext * side);
  gl_Position = vec4(px.x / v[2].x * 2.0 - 1.0, 1.0 - px.y / v[2].y * 2.0, 0.0, 1.0);
  f_p0 = p0;
  f_p1 = p1;
  f_px = px;
}
