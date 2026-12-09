#version 300 es
// GLSL twin of rect.wgsl (fragment half): flat premultiplied colour.
precision highp float;
flat in vec4 f_color;
out vec4 o_color;

void main() {
  o_color = f_color;
}
