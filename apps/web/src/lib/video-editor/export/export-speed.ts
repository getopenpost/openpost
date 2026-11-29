/*
 * How fast exports really run on this device, per path. The export dialog's
 * estimate comes from a model of copy and encode speed; finished exports teach
 * it the gap between the model and this machine, its storage and its network.
 */
import type { InstantPlanKind } from './instant-plan';

const STORAGE_KEY = 'openpost:video-editor:export-speed';
// Each finished export moves the factor halfway towards what it measured.
const SMOOTHING = 0.5;
const MIN_FACTOR = 0.5;
const MAX_FACTOR = 30;

type SpeedFactors = Partial<Record<InstantPlanKind, number>>;

function read(): SpeedFactors {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
		if (!parsed || typeof parsed !== 'object') return {};
		const factors: SpeedFactors = {};
		for (const kind of ['instant', 'instant-video', 'render'] as const) {
			const value: unknown = Reflect.get(parsed, kind);
			if (typeof value === 'number' && Number.isFinite(value)) factors[kind] = value;
		}
		return factors;
	} catch {
		return {};
	}
}

function clamp(value: number): number {
	return Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, value));
}

/** How much slower (above 1) or faster than the model exports of this kind ran here. */
export function exportSpeedFactor(kind: InstantPlanKind): number {
	return clamp(read()[kind] ?? 1);
}

/** Learns from one finished export: the model's seconds against the measured ones. */
export function recordExportSpeed(
	kind: InstantPlanKind,
	modelledSeconds: number,
	actualSeconds: number
): void {
	if (!(modelledSeconds > 0) || !(actualSeconds > 0)) return;
	const factors = read();
	const measured = clamp(actualSeconds / modelledSeconds);
	const previous = factors[kind];
	factors[kind] = previous === undefined ? measured : previous + (measured - previous) * SMOOTHING;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(factors));
	} catch {
		// The estimate stays on the model when storage is blocked.
	}
}
