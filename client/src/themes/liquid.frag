#version 300 es
precision highp float;

uniform sampler2D wallpaper;
uniform vec2 viewport;
uniform vec2 pointer;
uniform vec3 pulse;
uniform vec4 panel;
uniform float radius;
uniform float opacity;
uniform float thickness;
uniform vec3 optics; // transparency, refraction, motion
uniform vec2 drift;
in vec2 position;
out vec4 pixel;

// One mip level per octave of blur. Four rotated taps soften the mip grid.
vec3 frost(vec2 uv, vec2 stepUV, float level) {
  vec2 a = vec2(.67, .29) * stepUV;
  vec2 b = vec2(-.29, .67) * stepUV;
  return .25 * (textureLod(wallpaper, uv + a, level).rgb
              + textureLod(wallpaper, uv - a, level).rgb
              + textureLod(wallpaper, uv + b, level).rgb
              + textureLod(wallpaper, uv - b, level).rgb);
}

void main() {
  // Signed distance and outward normal of the rounded panel in CSS pixels.
  vec2 halfSize = panel.zw * .5;
  vec2 p = position - panel.xy - halfSize;
  vec2 q = abs(p) - halfSize + radius;
  vec2 corner = max(q, 0.);
  float depth = radius - length(corner) - min(max(q.x, q.y), 0.);
  if (depth < 0.) discard;
  vec2 normal = sign(p) * corner / max(length(corner), .001);
  vec2 size = vec2(textureSize(wallpaper, 0));
  float scale = max(viewport.x / size.x, viewport.y / size.y);
  vec2 uvStep = 1. / (scale * size);

  // A clear convex lip bends rays towards the center. The thicker interior
  // diffuses light progressively, preserving more detail near the perimeter.
  float width = min(21. * thickness, min(halfSize.x, halfSize.y) * .74);
  float slope = max(1. - depth / width, 0.);
  float bend = 1. - sqrt(max(0., 1. - slope * slope));
  vec2 cursor = pointer - position;
  float proximity = exp(-dot(cursor, cursor) / 41000.);
  vec2 offset = -normal * (bend * 1.55 + .16 * slope) * width;
  offset *= optics.y * 1.45;
  offset += cursor * (.06 * proximity * optics.z);

  // A tap or drop sends a brief wave of clearer glass through nearby panels.
  float wave = 0.;
  if (pulse.z < 1.) {
    vec2 delta = position - pulse.xy;
    float d = length(delta);
    float front = (d - 310. * pulse.z) / (13. + pulse.z * 27.);
    wave = exp(-front * front) * (1. - pulse.z) * optics.z;
    offset += delta / max(d, 1.) * (11. * wave * front);
  }
  vec2 uv = .5 + (position + offset - drift - .5 * viewport) * uvStep / 1.025;
  float diffusion = smoothstep(1.5, width + 10., depth);
  float spread = mix(.7, mix(25., 11., optics.x) + 5. * p.y / halfSize.y, diffusion) * (1. - .58 * wave);
  float level = log2(max(1., spread / scale));
  vec3 light = frost(uv, uvStep * spread, level);

  if (slope > .1) {
    vec2 dispersion = uvStep * normal * (3.4 * slope * slope * thickness * optics.y);
    light.r = textureLod(wallpaper, uv + dispersion, level).r;
    light.b = textureLod(wallpaper, uv - dispersion, level).b;
  }

  // Limit bright regions behind text while keeping the wallpaper's hue.
  float luma = dot(light, vec3(.2126, .7152, .0722));
  light = mix(vec3(luma), light, 1.17);
  float transmission = mix(.92, .72, diffusion) / (1. + luma * (1.35 + luma));
  vec3 color = light * transmission * mix(.13, 1.24, optics.x) + vec3(.028, .049, .089);
  // A second, displaced band of light inside the bevel.
  float inner = exp(-abs(depth - width * .38) * .48);
  color += inner * (.035 + .11 * proximity) * (light + vec3(.15, .28, .33)) * optics.y;
  color += (.04 - .023 * p.y / halfSize.y) * vec3(.86, .95, 1.);
  color += vec3(.055, .09, .112) * (proximity * (1. - .63 * luma) + .76 * wave);

  // Directional specular rim, a second internal reflection and a moving catchlight.
  float facing = dot(normal, vec2(-.54, -.842));
  float glint = pow(abs(facing), 4.);
  float rim = 1. - smoothstep(.35, 1.8, depth);
  float caustic = exp(-abs(depth - 3.8) * .66);
  float spark = proximity * (.25 + .75 * abs(dot(normal, cursor / max(1., length(cursor)))));
  color += vec3(.85, .94, 1.) * (rim * (.12 + .47 * glint + .62 * spark)
           + caustic * (.036 + .095 * glint + .12 * spark) * thickness
           + slope * slope * (.07 + .09 * facing + .16 * spark));
  float coverage = smoothstep(0., 1., depth) * opacity;
  pixel = vec4(clamp(color, 0., 1.) * coverage, coverage);
}
