#version 300 es
precision highp float;
layout(std140) uniform U { vec4 v[4]; };
out vec4 o_color;

void main() {
  o_color = v[1];
}
