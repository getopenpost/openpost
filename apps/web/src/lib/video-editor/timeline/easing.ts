/**
 * The one easing vocabulary for keyframes, speed ramps, motion presets and
 * agents: twelve named curves plus custom curves.
 *
 * A segment stores its curve as an `EasingType`. Named curves are defined
 * only here, so the UI, the renderer and agent operations agree on what
 * "Ease in" means. `cubic-bezier` is a custom curve and `spring` a custom
 * spring (saved springs); both read their parameters from the segment's
 * `EasingConfig`.
 *
 * The cubic bezier solver and the custom spring are adapted from FreeCut
 * (MIT), shared/utils/easing.ts.
 */
import {
	DEFAULT_BEZIER_POINTS,
	DEFAULT_SPRING_PARAMS,
	type BezierControlPoints,
	type EasingConfig,
	type EasingType,
	type NamedEasing,
	type SpringParameters
} from '$lib/video-editor/project/types';

/** Direction filter in the easing picker. */
export type EasingDirection = 'in' | 'out' | 'both';
/** Visual family, used to color segment bars and group the picker. */
export type EasingFamily = 'linear' | 'hold' | 'ease' | 'spring' | 'custom';

type CurveDefinition =
	| { kind: 'linear' }
	| { kind: 'hold' }
	| { kind: 'bezier'; bezier: BezierControlPoints }
	| { kind: 'spring'; damping: number };

interface NamedCurve {
	id: NamedEasing;
	family: EasingFamily;
	/** Directions the picker lists the curve under. Linear and Hold appear in every filter. */
	directions: readonly EasingDirection[];
	curve: CurveDefinition;
}

const ALL_DIRECTIONS: readonly EasingDirection[] = ['in', 'out', 'both'];

/**
 * The twelve named curves, in picker order (a 4x3 grid). Springs are damped
 * oscillators normalized to settle within the segment, so only the damping
 * ratio shapes them.
 */
export const NAMED_EASINGS: readonly NamedCurve[] = [
	{ id: 'linear', family: 'linear', directions: ALL_DIRECTIONS, curve: { kind: 'linear' } },
	{ id: 'hold', family: 'hold', directions: ALL_DIRECTIONS, curve: { kind: 'hold' } },
	{
		id: 'smooth',
		family: 'ease',
		directions: ['both'],
		curve: { kind: 'bezier', bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }
	},
	{
		id: 'ease-in',
		family: 'ease',
		directions: ['in'],
		curve: { kind: 'bezier', bezier: { x1: 0.42, y1: 0, x2: 1, y2: 1 } }
	},
	{
		id: 'ease-out',
		family: 'ease',
		directions: ['out'],
		curve: { kind: 'bezier', bezier: { x1: 0, y1: 0, x2: 0.58, y2: 1 } }
	},
	{
		id: 'snappy',
		family: 'ease',
		directions: ['out'],
		curve: { kind: 'bezier', bezier: { x1: 0.16, y1: 1, x2: 0.3, y2: 1 } }
	},
	{
		id: 'anticipate',
		family: 'ease',
		directions: ['in', 'both'],
		curve: { kind: 'bezier', bezier: { x1: 1, y1: -0.4, x2: 0.35, y2: 0.95 } }
	},
	{
		id: 'overshoot',
		family: 'ease',
		directions: ['out'],
		curve: { kind: 'bezier', bezier: { x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 } }
	},
	{
		id: 'gentle-spring',
		family: 'spring',
		directions: ['out'],
		curve: { kind: 'spring', damping: 0.8 }
	},
	{
		id: 'bouncy-spring',
		family: 'spring',
		directions: ['out'],
		curve: { kind: 'spring', damping: 0.32 }
	},
	{
		id: 'snappy-spring',
		family: 'spring',
		directions: ['out'],
		curve: { kind: 'spring', damping: 0.64 }
	},
	{
		id: 'wobbly-spring',
		family: 'spring',
		directions: ['out'],
		curve: { kind: 'spring', damping: 0.18 }
	}
];

// Keyed by plain strings so stored and agent-provided names look up without casts.
const NAMED_BY_ID = new Map<string, NamedCurve>(NAMED_EASINGS.map((entry) => [entry.id, entry]));

export function isNamedEasing(value: string): value is NamedEasing {
	return NAMED_BY_ID.has(value);
}

export function isEasingType(value: string): value is EasingType {
	return isNamedEasing(value) || value === 'cubic-bezier' || value === 'spring';
}

export function easingFamily(easing: EasingType): EasingFamily {
	return NAMED_BY_ID.get(easing)?.family ?? 'custom';
}

/** Bezier points of a named bezier curve, used to seed the custom curve editor. */
export function namedEasingBezier(easing: EasingType): BezierControlPoints | null {
	const curve = NAMED_BY_ID.get(easing)?.curve;
	return curve?.kind === 'bezier' ? { ...curve.bezier } : null;
}

/** The named curve whose bezier matches these points exactly, if any. */
export function namedEasingForBezier(points: BezierControlPoints): NamedEasing | null {
	for (const entry of NAMED_EASINGS) {
		if (entry.curve.kind === 'bezier' && sameBezier(entry.curve.bezier, points)) return entry.id;
	}
	return null;
}

export function sameBezier(left: BezierControlPoints, right: BezierControlPoints): boolean {
	return (
		left.x1 === right.x1 && left.y1 === right.y1 && left.x2 === right.x2 && left.y2 === right.y2
	);
}

export function cubicBezier(progress: number, points: BezierControlPoints): number {
	const { x1, y1, x2, y2 } = points;
	if (progress <= 0) return 0;
	if (progress >= 1) return 1;

	const cx = 3 * x1;
	const bx = 3 * (x2 - x1) - cx;
	const ax = 1 - cx - bx;
	const cy = 3 * y1;
	const by = 3 * (y2 - y1) - cy;
	const ay = 1 - cy - by;

	let curveProgress = progress;
	for (let iteration = 0; iteration < 8; iteration += 1) {
		const x = ((ax * curveProgress + bx) * curveProgress + cx) * curveProgress;
		const distance = x - progress;
		if (Math.abs(distance) < 1e-6) break;

		const derivative = (3 * ax * curveProgress + 2 * bx) * curveProgress + cx;
		if (Math.abs(derivative) < 1e-6) break;

		curveProgress -= distance / derivative;
		curveProgress = Math.max(0, Math.min(1, curveProgress));
	}

	return ((ay * curveProgress + by) * curveProgress + cy) * curveProgress;
}

/**
 * Underdamped spring normalized to settle (within about 2%) at the end of
 * the segment. With that normalization only the damping ratio shapes it.
 */
function dampedSpring(progress: number, damping: number): number {
	if (progress <= 0) return 0;
	if (progress >= 1) return 1;
	const decay = 4 * progress;
	const frequency = (decay * Math.sqrt(1 - damping * damping)) / damping;
	const ratio = damping / Math.sqrt(1 - damping * damping);
	return 1 - Math.exp(-decay) * (Math.cos(frequency) + ratio * Math.sin(frequency));
}

/** Custom spring from tension, friction and mass. Peaks are capped at 1.2. */
function customSpring(progress: number, params: SpringParameters): number {
	const { tension, friction, mass } = params;
	if (progress <= 0) return 0;
	if (progress >= 1) return 1;

	const omega0 = Math.sqrt(tension / mass);
	const zeta = friction / (2 * Math.sqrt(tension * mass));
	const settleTime = 4 / (zeta * omega0);
	const scaledProgress = progress * settleTime;

	let value: number;
	if (zeta < 1) {
		const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
		value =
			1 -
			Math.exp(-zeta * omega0 * scaledProgress) *
				(Math.cos(omegaD * scaledProgress) +
					((zeta * omega0) / omegaD) * Math.sin(omegaD * scaledProgress));
	} else if (zeta === 1) {
		value = 1 - Math.exp(-omega0 * scaledProgress) * (1 + omega0 * scaledProgress);
	} else {
		const firstRoot = -omega0 * (zeta - Math.sqrt(zeta * zeta - 1));
		const secondRoot = -omega0 * (zeta + Math.sqrt(zeta * zeta - 1));
		value =
			1 -
			(secondRoot * Math.exp(firstRoot * scaledProgress) -
				firstRoot * Math.exp(secondRoot * scaledProgress)) /
				(secondRoot - firstRoot);
	}

	return Math.max(0, Math.min(1.2, value));
}

function evaluateCurve(progress: number, curve: CurveDefinition): number {
	switch (curve.kind) {
		case 'linear':
			return progress;
		case 'hold':
			return 0;
		case 'bezier':
			return cubicBezier(progress, curve.bezier);
		case 'spring':
			return dampedSpring(progress, curve.damping);
	}
}

/**
 * Eased progress for one segment. `config` is read only for custom curves
 * (`cubic-bezier`, `spring`); named curves ignore it.
 */
export function evaluateEasing(
	progress: number,
	easing: EasingType | undefined,
	config?: EasingConfig | null
): number {
	const clamped = Math.max(0, Math.min(1, progress));
	if (easing === 'cubic-bezier')
		return cubicBezier(clamped, config?.bezier ?? DEFAULT_BEZIER_POINTS);
	if (easing === 'spring') return customSpring(clamped, config?.spring ?? DEFAULT_SPRING_PARAMS);
	// Holds keep the start value for the whole segment; the next key takes over at its frame.
	const named = NAMED_BY_ID.get(easing ?? 'linear');
	return named ? evaluateCurve(clamped, named.curve) : clamped;
}

/** Normalized curve samples for thumbnails and segment previews. */
export function easingSamples(
	easing: EasingType,
	config: EasingConfig | null | undefined,
	count = 32
): Array<{ x: number; y: number }> {
	if (easing === 'hold') {
		return [
			{ x: 0, y: 0 },
			{ x: 1, y: 0 },
			{ x: 1, y: 1 }
		];
	}
	return Array.from({ length: count + 1 }, (_, index) => {
		const x = index / count;
		return { x, y: evaluateEasing(x, easing, config) };
	});
}

/** Stored config for a segment: only custom curves carry one. */
export function easingConfigFor(
	easing: EasingType,
	config?: EasingConfig | null
): EasingConfig | undefined {
	if (easing === 'cubic-bezier') {
		return { type: 'cubic-bezier', bezier: { ...(config?.bezier ?? DEFAULT_BEZIER_POINTS) } };
	}
	if (easing === 'spring') {
		return { type: 'spring', spring: { ...(config?.spring ?? DEFAULT_SPRING_PARAMS) } };
	}
	return undefined;
}

export function clampBezierValue(key: keyof BezierControlPoints, value: number): number {
	if (key === 'x1' || key === 'x2') return Math.max(0, Math.min(1, value));
	return Math.max(-2, Math.min(3, value));
}
