#version 300 es
// GLSL twin of line.wgsl (fragment half). Uniform block convention: crate/src/prim/uniforms.rs.
precision highp float;
layout(std140) uniform U { vec4 v[4]; };
flat in vec2 f_p0;
flat in vec2 f_p1;
in vec2 f_px;
out vec4 o_color;

void main() {
  uint flags = uint(v[2].w);
  vec2 ba = f_p1 - f_p0;
  vec2 pa = f_px - f_p0;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0e-6), 0.0, 1.0);
  float dist = length(pa - ba * h);
  float alpha = clamp(v[2].z * 0.5 - dist + 0.5, 0.0, 1.0);
  if (alpha <= 0.0) {
    discard;
  }
  if ((flags & 4u) != 0u) {
    float dpr = fract(v[2].w) * 16.0;
    if (fract(f_px.x / (4.0 * dpr * 2.0)) >= 0.5) {
      discard;
    }
  }
  vec4 col = v[3];
  if ((flags & 2u) != 0u) {
    col = col * 0.25;
  }
  o_color = col * alpha;
}
