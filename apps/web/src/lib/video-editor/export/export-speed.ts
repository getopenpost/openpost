/*
 * How fast exports really run on this device, per path. The export dialog's
 * estimate comes from a model of copy and encode speed; finished exports teach
 * it the gap between the model and this machine, its storage and its network.
 */
import { z } from 'zod';
import type { InstantPlanKind } from './instant-plan';

const STORAGE_KEY = 'openpost:video-editor:export-speed';
// Each finished export moves the factor halfway towards what it measured.
const SMOOTHING = 0.5;
const MIN_FACTOR = 0.5;
const MAX_FACTOR = 30;

const factor = z.number().finite().optional();
const speedFactorsSchema = z.object({
	instant: factor,
	'instant-video': factor,
	render: factor
});
type SpeedFactors = z.infer<typeof speedFactorsSchema>;

function read(): SpeedFactors {
	try {
		const parsed = speedFactorsSchema.safeParse(
			JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
		);
		return parsed.success ? parsed.data : {};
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
