/**
 * Flight path and geometry for the paper plane in the home page scene. The plane circles the
 * headline on a tilted orbit: near and large in front of the sun, small and far behind the title.
 */

type Vec3 = readonly [number, number, number];
type Vec4 = [number, number, number, number];

/** Camera distance in orbit radii. Smaller values exaggerate the difference between near and far. */
const CAMERA = 2.35;

/** Perspective scale at the orbit's midpoint. Anything smaller is on the far side of the sun. */
export const FAR_SIDE = (CAMERA - 1) / CAMERA;

/**
 * The same path in GLSL, for the contrail. `orbit` is centre x, centre y, radius, tilt; `view`
 * carries the plane size. Returns screen x, screen y and the perspective scale.
 */
export const FLIGHT_GLSL = `
vec3 flightPoint(float a, vec4 orbit, vec4 view) {
  float x = cos(a);
  float z = sin(a);
  float y = orbit.w * z + 0.07 * sin(a * 2.0 + 0.6);
  float scale = ${(CAMERA - 1).toFixed(2)} / (${CAMERA.toFixed(2)} - z);
  return vec3(orbit.x + x * orbit.z * scale, orbit.y + y * orbit.z * scale, scale);
}
`;

function point(a: number, tilt: number): Vec3 {
	return [Math.cos(a), tilt * Math.sin(a) + 0.07 * Math.sin(a * 2 + 0.6), Math.sin(a)];
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0]
];
const unit = (a: Vec3): Vec3 => {
	const length = Math.hypot(...a) || 1;
	return [a[0] / length, a[1] / length, a[2] / length];
};

// Right, up, forward. A dart: two wings and a keel folded from one sheet.
const NOSE: Vec3 = [0, 0, 1.35];
const LEFT_TIP: Vec3 = [-0.95, 0.16, -0.95];
const RIGHT_TIP: Vec3 = [0.95, 0.16, -0.95];
const LEFT_FOLD: Vec3 = [-0.13, 0.05, -0.9];
const RIGHT_FOLD: Vec3 = [0.13, 0.05, -0.9];
const KEEL: Vec3 = [0, -0.52, -0.78];

// Palette slots in HeroScene: 5 cream, 3 green, 1 orange.
const FACES = [
	{ points: [NOSE, LEFT_TIP, LEFT_FOLD], ink: 5 },
	{ points: [NOSE, RIGHT_FOLD, RIGHT_TIP], ink: 5 },
	{ points: [NOSE, LEFT_FOLD, KEEL], ink: 3 },
	{ points: [NOSE, KEEL, RIGHT_FOLD], ink: 1 }
] as const;

const LIGHT = unit([-0.35, -0.85, 0.4]);

export interface FlightInput {
	/** Position on the orbit in radians. */
	angle: number;
	/** Orbit centre, orbit radius and plane size in CSS pixels. */
	center: readonly [number, number];
	radius: number;
	size: number;
	/** Extra roll around the plane's own axis, in radians. */
	roll: number;
}

const TILT = 0.34;

/** Screen-space triangles for one frame, sorted back to front, plus the orbit uniforms. */
export function flightFrame({ angle, center, radius, size, roll }: FlightInput) {
	const tilt = TILT;
	const orbit: Vec4 = [center[0], center[1], radius, tilt];
	const here = point(angle, tilt);
	const ahead = point(angle + 0.02, tilt);
	const forward = unit(add(ahead, here, -1));
	// Lean into the turn and tip the wings toward the viewer. Screen y points down.
	const inward = unit([-here[0], 0, -here[2]]);
	const lean = add([0, -1, 0.75], inward, 0.45);
	const right0 = unit(cross(forward, unit(lean)));
	const up0 = unit(cross(right0, forward));
	const c = Math.cos(roll);
	const s = Math.sin(roll);
	const right = add([right0[0] * c, right0[1] * c, right0[2] * c], up0, s);
	const up = add([up0[0] * c, up0[1] * c, up0[2] * c], right0, -s);

	const scaled = size / orbit[2];
	const world = (v: Vec3): Vec3 =>
		add(add(add(here, right, v[0] * scaled), up, v[1] * scaled), forward, v[2] * scaled);
	const project = (v: Vec3): [number, number] => {
		const scale = (CAMERA - 1) / (CAMERA - v[2]);
		return [orbit[0] + v[0] * orbit[2] * scale, orbit[1] + v[1] * orbit[2] * scale];
	};

	const faces = FACES.map(({ points, ink }) => {
		const [a, b, d] = [world(points[0]), world(points[1]), world(points[2])];
		const normal = unit(cross(add(b, a, -1), add(d, a, -1)));
		const lit = Math.abs(dot(normal, LIGHT));
		const [pa, pb, pd] = [project(a), project(b), project(d)];
		return {
			depth: (a[2] + b[2] + d[2]) / 3,
			first: [pa[0], pa[1], pb[0], pb[1]] as Vec4,
			second: [pd[0], pd[1], Math.min(0.85, Math.max(0, 0.72 - lit * 0.85)), ink] as Vec4
		};
	})
		.sort((a, b) => a.depth - b.depth)
		.map((face): [Vec4, Vec4] => [face.first, face.second]);

	return { orbit, view: [size, 0, 0, 0] as Vec4, faces };
}
