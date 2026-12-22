/**
 * GLSL fields for the home page. Each section draws a different subject with a different grain, so
 * no two look alike. Ripples, ridgelines, wind, orb, halftone and silk are adapted from dithercn's
 * backgrounds (MIT, attributed in packages/dither/NOTICE.md).
 */

/** Keeps the top of a tile, where its words sit, free of dots. Distances are in 2px cells. */
const BELOW_COPY = `
float belowCopy(vec2 uv, vec2 res) { return smoothstep(76.0, 118.0, (1.0 - uv.y) * res.y); }`;

/** Rings from the sender, plus one bright ring from the reply button each time a reply goes out (`pulse`: x, y, age). */
export const RIPPLES = `${BELOW_COPY}
float ringTrain(vec2 p, vec2 at, float aspect, float t, float phase) {
  float d = length(p - vec2(at.x * aspect, 1.0 - at.y));
  float wave = 0.5 + 0.5 * cos(d * 58.0 - t * 1.5 + phase);
  return smoothstep(0.7, 0.94, wave) * exp(-d * 2.3) * smoothstep(0.0, 0.05, d);
}
float field(vec2 uv, vec2 res, float t) {
  float aspect = res.x / res.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  p += 0.012 * vec2(snoise(p * 1.4 + vec2(t * 0.05, 0.0)), snoise(p * 1.4 + vec2(5.2, t * 0.04)));
  float sum = ringTrain(p, vec2(0.14, 0.66), aspect, t, 0.0) * mix(0.3, 1.0, belowCopy(uv, res));
  float d = length(p - vec2(pulse.x * aspect, 1.0 - pulse.y));
  float ring = exp(-pow((d - pulse.z * 0.62) * 20.0, 2.0)) * exp(-pulse.z * 1.5);
  return clamp(sum * 0.85 + ring * 1.3, 0.0, 1.0);
}`;

/** Stacked plots, one per post. Quiet posts are flat lines and the ones that travel rise and warm up. */
export const RIDGELINES = `
float ridge(float x, float i, float t) {
  float off = (x - 0.62) / 0.2;
  float near = exp(-off * off);
  float peaks = max(snoise(vec2(x * 8.0 + i * 0.37, i * 0.61 + t * 0.07)) * 0.85 + snoise(vec2(x * 19.0 - i * 0.53, i * 1.3 - t * 0.09)) * 0.25 + 0.12, 0.0);
  float touch = exp(-pow((x - pointer.x) / 0.07, 2.0)) * exp(-pow((i / 21.0 - pointer.y) / 0.2, 2.0)) * pointer.z;
  return near * (peaks * peaks * 5.2 + 0.2) + 0.12 * snoise(vec2(x * 34.0, i * 2.1 + t * 0.05)) + touch * 3.4;
}
float field(vec2 uv, vec2 res, float t) {
  float gap = 0.78 / 21.0;
  float tone = 0.0;
  for (int k = 0; k < 22; k++) {
    float i = float(k);
    float base = 0.8 - i * gap;
    if (uv.y > base + gap * 8.0) continue;
    float h = ridge(uv.x, i, t);
    float y = base + h * gap;
    float slope = (ridge(uv.x + 1.0 / res.x, i, t) - h) * gap * res.y;
    float d = abs(uv.y - y) * res.y / sqrt(1.0 + slope * slope);
    float heat = clamp(h / 4.2, 0.0, 1.0);
    if (uv.y < y) tone = 0.22 * smoothstep(0.35, 0.9, heat) * exp(-(y - uv.y) / gap);
    if (d < 0.62) tone = heat > 0.5 ? 1.0 : heat > 0.2 ? 0.667 : 0.334;
  }
  return tone;
}`;

/** Wind blowing left to right through the steps of a workflow. */
export const WIND = `${BELOW_COPY}
float stream(vec2 p, float t) {
  vec2 q = p * vec2(0.42, 0.8) - vec2(t * 0.07, 0.0) + vec2(3.7, 1.9);
  q += 0.45 * vec2(snoise(q * 0.3 + vec2(0.0, t * 0.03)), snoise(q * 0.3 + vec2(t * 0.02, 6.1)));
  return p.y + (0.78 * snoise(q * 0.5) + 0.22 * snoise(q * 1.1 + vec2(5.2, -2.4))) * 0.36;
}
float field(vec2 uv, vec2 res, float t) {
  vec2 p = (uv - 0.5) * res * 0.01;
  float s = stream(p, t);
  float slope = length(vec2(stream(p + vec2(0.01, 0.0), t) - s, stream(p + vec2(0.0, 0.01), t) - s)) / 0.01;
  float v = s * 13.0;
  float id = floor(v + 0.5);
  float off = abs(v - id) / (max(slope, 0.5) * 0.13);
  float seed = hash21(vec2(id, 3.7));
  float phase = p.x * 0.9 - t * 0.5 * mix(0.6, 1.5, seed) + hash21(vec2(id, 9.1)) * 7.0;
  float here = step(0.42, hash21(vec2(id, floor(phase))));
  float tail = pow(smoothstep(0.35, 1.0, fract(phase)), 1.4);
  float width = mix(0.7, 2.2, tail);
  return (1.0 - smoothstep(width * 0.5 - 0.5, width * 0.5 + 0.5, off)) * tail * here * belowCopy(uv, res);
}`;

/** A lit, breathing sphere that leans toward the pointer. `ORB_INK` lights it. */
export const ORB = `
vec3 orbAt(vec2 uv, vec2 res, float t) {
  vec2 q = (uv - vec2(0.6, 0.46)) * res / min(res.x, res.y) - lean * 0.04;
  float a = atan(q.y, q.x);
  float wobble = 0.012 * sin(3.0 * a + t * 0.9) + 0.008 * sin(5.0 * a - t * 1.2 + 1.3);
  return vec3(q, length(q) / (0.4 * (1.0 + wobble)));
}
float field(vec2 uv, vec2 res, float t) {
  float d = orbAt(uv, res, t).z;
  return d < 1.0 ? 1.0 : max(0.0, 0.56 * exp(-(d - 1.0) * 3.4) - 0.1);
}`;
export const ORB_INK = `
vec4 colorField(vec2 uv, vec2 res, float t) {
  vec3 o = orbAt(uv, res, t);
  if (o.z >= 1.0) return dither_paletteEntry(3.0);
  vec3 n = vec3(normalize(o.xy) * o.z, sqrt(1.0 - o.z * o.z));
  vec3 light = normalize(vec3(-0.5 + lean.x * 0.5, 0.6 + lean.y * 0.5, 0.7));
  float swirl = fbm(n.xy * 1.9 + vec2(t * 0.08, t * 0.05)) - 0.5;
  float tone = 0.04 + 0.86 * pow(max(dot(n, light), 0.0), 1.25) + 0.3 * pow(1.0 - n.z, 3.0) + 0.34 * swirl;
  tone += 0.9 * pow(max(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0), 42.0);
  vec2 cell = floor(uv * res);
  float th = (floor(texture2D(u_thresholds, (mod(cell, u_matrixSize) + 0.5) / u_matrixSize).r * 255.0 + 0.5) + 0.5 * u_rankStep) / 256.0;
  float s = clamp(tone, 0.0, 0.999) * 4.0;
  return dither_paletteEntry(1.0 + min(floor(s) + step(th, fract(s)), 4.0));
}`;

/** How many tiles press on the halftone screen. Two positions, as shares of the screen, use one `vec4`. */
export const PRESSED = 18;
const PAIRS = Array.from({ length: PRESSED / 2 }, (_, index) => `tile${index}`);
/** A print screen of round dots that swell under every channel tile. */
export const HALFTONE = `
float press(vec2 at, vec2 tile) { return exp(-pow(length(at - tile) / reach, 2.0)); }
float field(vec2 uv, vec2 res, float t) {
  vec2 px = vec2(uv.x, 1.0 - uv.y) * res;
  mat2 turn = mat2(0.9397, 0.342, -0.342, 0.9397);
  vec2 q = turn * px / pitch;
  vec2 id = floor(q) + 0.5;
  vec2 at = (id * pitch) * turn;
  float weight = 0.0;
${PAIRS.map((name) => `  weight = max(weight, max(press(at, ${name}.xy * res), press(at, ${name}.zw * res)));`).join('\n')}
  float swell = 0.5 + 0.5 * snoise(at * 0.0022 / (pitch * 0.055) + vec2(t * 0.06, -t * 0.04));
  float grow = smoothstep(0.1, 1.0, at.y / res.y);
  float radius = 0.1 + 0.2 * swell * (0.35 + 0.65 * grow) + 0.34 * weight;
  return clamp((min(radius, 0.56) - length(q - id)) * pitch + 0.5, 0.0, 1.0);
}`;

/** Folds of cloth catching the light. */
export const SILK = `
float cloth(vec2 p, float t) {
  float bend = 0.55 * sin(p.x * 0.9 + t * 0.14) + 0.3 * sin(p.x * 1.7 - p.y * 0.4 + t * 0.1 + 1.3) + 0.35 * snoise(p * 0.35 + vec2(t * 0.02, 0.0));
  float across = (p.y + bend) * 3.4;
  across += 0.6 * sin(across * 0.5 + p.x * 0.3 + t * 0.06);
  return sin(across + 0.4 * sin(p.x * 0.7 - t * 0.08));
}
float field(vec2 uv, vec2 res, float t) {
  vec2 c = (uv - 0.5) * vec2(res.x / res.y, 1.0) * 3.0;
  vec2 p = mat2(0.88, 0.47, -0.47, 0.88) * c;
  float e = 3.0 / res.y;
  float h = cloth(p, t);
  vec2 grad = vec2(cloth(p + vec2(e, 0.0), t) - h, cloth(p + vec2(0.0, e), t) - h) / e / 3.8;
  vec3 n = normalize(vec3(-grad * 1.5, 1.0));
  vec3 light = normalize(vec3(-0.45, 0.65, 0.6));
  float shine = pow(max(dot(n, normalize(light + vec3(0.0, 0.0, 1.0))), 0.0), 30.0);
  return clamp(pow(smoothstep(0.25, 1.0, 0.5 + 0.5 * dot(n, light)), 2.0) * 0.75 + shine * 0.6, 0.0, 1.0);
}`;
