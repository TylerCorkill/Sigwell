#version 300 es
// Same logic as test_rect.wgsl.
layout(std140) uniform U { vec4 v[4]; };

void main() {
  float x = ((gl_VertexID & 1) == 1) ? v[0].z : v[0].x;
  float y = ((gl_VertexID & 2) == 2) ? v[0].w : v[0].y;
  gl_Position = vec4(x, y, 0.0, 1.0);
}
