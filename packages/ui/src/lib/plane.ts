/**
 * The paper plane that stands for a post. It follows a smooth path through screen space, where
 * `s` is its distance: 1 is near the viewer and smaller values are farther away.
 */
type Vec3 = readonly [number, number, number];

export interface Waypoint {
  x: number;
  y: number;
  s: number;
}

export interface Pose extends Waypoint {
  forward: Vec3;
  up: Vec3;
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A curve through every waypoint, sampled so equal steps of `t` cover equal real distances. */
export function createPath(points: Waypoint[], depth: number) {
  const samples: Waypoint[] = [];
  const travelled = [0];
  const detail = 24;
  const at = (index: number) =>
    points[Math.min(points.length - 1, Math.max(0, index))] ?? { x: 0, y: 0, s: 1 };
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const curve = (key: "x" | "y" | "s", t: number) =>
      0.5 *
      (2 * b[key] +
        (c[key] - a[key]) * t +
        (2 * a[key] - 5 * b[key] + 4 * c[key] - d[key]) * t * t +
        (3 * b[key] - a[key] - 3 * c[key] + d[key]) * t * t * t);
    const last = i === points.length - 2 ? detail : detail - 1;
    for (let step = 0; step <= last; step++) {
      const t = step / detail;
      samples.push({ x: curve("x", t), y: curve("y", t), s: curve("s", t) });
    }
  }
  for (let i = 1; i < samples.length; i++) {
    const [a, b] = [samples[i - 1], samples[i]];
    if (!a || !b) continue;
    // The far side of the path covers more ground per pixel.
    const distance = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.2, (a.s + b.s) / 2);
    travelled.push((travelled[i - 1] ?? 0) + distance);
  }
  const length = travelled[travelled.length - 1] ?? 0;

  const point = (t: number): Waypoint => {
    const target = Math.min(1, Math.max(0, t)) * length;
    let low = 0;
    let high = travelled.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((travelled[middle] ?? 0) <= target) low = middle;
      else high = middle;
    }
    const [a, b] = [samples[low], samples[high]];
    if (!a || !b) return at(0);
    const [from, to] = [travelled[low] ?? 0, travelled[high] ?? 0];
    const k = to > from ? (target - from) / (to - from) : 0;
    return { x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), s: mix(a.s, b.s, k) };
  };
  const heading = (t: number): Vec3 => {
    const a = point(Math.max(0, t - 0.008));
    const b = point(Math.min(1, t + 0.008));
    return unit([b.x - a.x, b.y - a.y, (b.s - a.s) * depth]);
  };
  const pose = (t: number): Pose => {
    const forward = heading(t);
    // Lean into the turn, with the wings tipped toward the viewer. Screen y points down.
    const turn = add(heading(Math.min(1, t + 0.02)), heading(Math.max(0, t - 0.02)), -1);
    return { ...point(t), forward, up: unit(add([0, -1, 0.75], turn, 0.9)) };
  };
  return { length, point, pose };
}

export type Path = ReturnType<typeof createPath>;

/** Turns one pose into another, for a landing. */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  const along = (from: Vec3, to: Vec3) =>
    unit([mix(from[0], to[0], t), mix(from[1], to[1], t), mix(from[2], to[2], t)]);
  return {
    x: mix(a.x, b.x, t),
    y: mix(a.y, b.y, t),
    s: mix(a.s, b.s, t),
    forward: along(a.forward, b.forward),
    up: along(a.up, b.up),
  };
}

// Right, up, forward. A dart: two wings and a keel folded from one sheet.
const NOSE: Vec3 = [0, 0, 1.35];
const LEFT_TIP: Vec3 = [-0.95, 0.16, -0.95];
const RIGHT_TIP: Vec3 = [0.95, 0.16, -0.95];
const LEFT_FOLD: Vec3 = [-0.13, 0.05, -0.9];
const RIGHT_FOLD: Vec3 = [0.13, 0.05, -0.9];
const KEEL: Vec3 = [0, -0.52, -0.78];
type Rgb = readonly [number, number, number];
/** Lit and shaded ink for each face: cream paper on top, green and orange underneath. */
const PAPER: [Rgb, Rgb] = [
  [255, 251, 242],
  [214, 197, 174],
];
const FACES: { points: [Vec3, Vec3, Vec3]; inks: [Rgb, Rgb] }[] = [
  { points: [NOSE, LEFT_TIP, LEFT_FOLD], inks: PAPER },
  { points: [NOSE, RIGHT_FOLD, RIGHT_TIP], inks: PAPER },
  {
    points: [NOSE, LEFT_FOLD, KEEL],
    inks: [
      [84, 112, 86],
      [45, 66, 52],
    ],
  },
  {
    points: [NOSE, KEEL, RIGHT_FOLD],
    inks: [
      [226, 126, 80],
      [173, 82, 45],
    ],
  },
];
const LIGHT = unit([-0.35, -0.85, 0.4]);

/** The plane as flat shapes, farthest first. `size` is in CSS pixels. */
export function planeFaces(pose: Pose, size: number) {
  const forward = unit(pose.forward);
  const right = unit(cross(forward, pose.up));
  const up = unit(cross(right, forward));
  const scale = size * pose.s;
  const place = (v: Vec3): Vec3 =>
    add(add([right[0] * v[0], right[1] * v[0], right[2] * v[0]], up, v[1]), forward, v[2]);
  return FACES.map(({ points, inks }) => {
    const corners = [place(points[0]), place(points[1]), place(points[2])] as const;
    const normal = unit(cross(add(corners[1], corners[0], -1), add(corners[2], corners[0], -1)));
    const lit = Math.min(1, Math.abs(dot(normal, LIGHT)) * 1.25);
    const ink = (channel: 0 | 1 | 2) => Math.round(mix(inks[1][channel], inks[0][channel], lit));
    return {
      corners: corners.map(([x, y]) => [pose.x + x * scale, pose.y + y * scale] as const),
      depth: corners[0][2] + corners[1][2] + corners[2][2],
      fill: `rgb(${ink(0)} ${ink(1)} ${ink(2)})`,
    };
  }).sort((a, b) => a.depth - b.depth);
}
export const FOLD_INK = "rgb(58 42 32 / 75%)";

/** Draws the plane with flat inks and thin folds, like the printed coast. */
export function drawPlane(context: CanvasRenderingContext2D, pose: Pose, size: number) {
  context.lineJoin = "round";
  context.lineWidth = Math.max(0.6, size * pose.s * 0.018);
  context.strokeStyle = FOLD_INK;
  for (const { corners, fill } of planeFaces(pose, size)) {
    context.beginPath();
    for (const [x, y] of corners) context.lineTo(x, y);
    context.closePath();
    context.fillStyle = fill;
    context.fill();
    context.stroke();
  }
}

/** The stitched line behind the plane. Dashes stay where they were left, and fade with age. */
export function drawTrail(
  context: CanvasRenderingContext2D,
  path: Path,
  { from, to, fade }: { from: number; to: number; fade: boolean },
  color: string,
) {
  const dash = 9 / path.length;
  const pitch = 19 / path.length;
  context.strokeStyle = color;
  context.lineCap = "round";
  for (let t = Math.ceil(from / pitch) * pitch; t < to - dash; t += pitch) {
    const [a, b] = [path.point(t), path.point(t + dash)];
    context.globalAlpha = fade ? Math.min(1, (t - from) / Math.max(0.001, to - from)) : 1;
    context.lineWidth = 1.75 * a.s;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
  }
  context.globalAlpha = 1;
}
