#version 300 es
// GLSL twin of area.wgsl (same maths). Uniform block convention: crate/src/prim/uniforms.rs.
layout(std140) uniform U { vec4 v[4]; };
layout(location = 0) in vec2 a_p;
layout(location = 1) in float a_top;

void main() {
  vec4 d = v[0];
  vec4 plot = v[1];
  bool is_log = (uint(v[2].w) & 1u) != 0u;
  float baseline = clamp(0.0, min(d.z, d.w), max(d.z, d.w));
  if (is_log) {
    baseline = d.z;
  }
  float y = baseline;
  bool missing = abs(a_p.y) > 1.0e38 || (is_log && a_p.y <= 0.0);
  if (a_top > 0.5 && !missing) {
    y = a_p.y;
    if (is_log) {
      y = log2(a_p.y) * 0.30102999566;
    }
  }
  float tx = (a_p.x - d.x) / (d.y - d.x);
  float ty = (y - d.z) / (d.w - d.z);
  float px = plot.x + tx * plot.z;
  float py = plot.y + (1.0 - ty) * plot.w;
  gl_Position = vec4(px / v[2].x * 2.0 - 1.0, 1.0 - py / v[2].y * 2.0, 0.0, 1.0);
}
