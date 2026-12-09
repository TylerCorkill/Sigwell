#version 300 es
// GLSL twin of rect.wgsl (same maths). Uniform block convention: crate/src/prim/uniforms.rs.
layout(std140) uniform U { vec4 v[4]; };
layout(location = 0) in vec4 a_r;
layout(location = 1) in vec4 a_col;
layout(location = 2) in float a_series;
flat out vec4 f_color;

float x_px(float x) {
  vec4 d = v[0];
  vec4 plot = v[1];
  return plot.x + (x - d.x) / (d.y - d.x) * plot.z;
}

float y_px(float y, bool is_log) {
  vec4 d = v[0];
  vec4 plot = v[1];
  float t = y;
  if (is_log) {
    t = (y <= 0.0) ? d.z : max(log2(y) * 0.30102999566, d.z);
  }
  float ty = (t - d.z) / (d.w - d.z);
  return plot.y + (1.0 - ty) * plot.w;
}

float snap(float t) {
  return floor(t + 0.5);
}

void main() {
  uint flags = uint(v[2].w);
  bool is_log = (flags & 1u) != 0u;

  float xa = x_px(a_r.x);
  float xb = x_px(a_r.y);
  float left = snap(min(xa, xb));
  float right = snap(max(xa, xb));
  if (right - left < 1.0) {
    left = snap((xa + xb) * 0.5 - 0.5);
    right = left + 1.0;
  }

  float ya = y_px(a_r.z, is_log);
  float yb = y_px(a_r.w, is_log);
  float top = snap(min(ya, yb));
  float bottom = snap(max(ya, yb));
  if (bottom - top < 1.0) {
    if (ya >= yb) {
      bottom = snap(ya);
      top = bottom - 1.0;
    } else {
      top = snap(ya);
      bottom = top + 1.0;
    }
  }

  vec2 px = vec2(((gl_VertexID & 1) != 0) ? right : left, ((gl_VertexID & 2) != 0) ? bottom : top);
  gl_Position = vec4(px.x / v[2].x * 2.0 - 1.0, 1.0 - px.y / v[2].y * 2.0, 0.0, 1.0);
  float a = a_col.a;
  if ((flags & 2u) != 0u && abs(a_series - v[3].x) > 0.5) {
    a *= 0.25;
  }
  f_color = vec4(a_col.rgb * a, a);
}
