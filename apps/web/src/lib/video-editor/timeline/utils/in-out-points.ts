/**
 * In/out point sanitization: keeps the marked range inside the timeline and
 * ordered (in < out) even after edits shrink the content.
 *
 * Ported from FreeCut (MIT) — utils/in-out-points.ts.
 */

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function normalizeFrame(frame: number | null | undefined): number | null {
	if (frame === null || frame === undefined || !Number.isFinite(frame)) return null;
	return Math.round(frame);
}

export interface InOutPoints {
	inPoint: number | null;
	outPoint: number | null;
}

export function sanitizeInOutPoints(params: {
	inPoint: number | null | undefined;
	outPoint: number | null | undefined;
	maxFrame: number;
}): InOutPoints {
	const safeMaxFrame = Number.isFinite(params.maxFrame) ? params.maxFrame : 1;
	const maxFrame = Math.max(1, Math.floor(safeMaxFrame));

	let inPoint = normalizeFrame(params.inPoint);
	let outPoint = normalizeFrame(params.outPoint);

	if (inPoint !== null) inPoint = clamp(inPoint, 0, maxFrame);
	if (outPoint !== null) outPoint = clamp(outPoint, 1, maxFrame);

	if (inPoint !== null && outPoint !== null && inPoint >= outPoint) {
		if (inPoint >= maxFrame) {
			return { inPoint: Math.max(0, maxFrame - 1), outPoint: maxFrame };
		}
		return { inPoint, outPoint: Math.min(maxFrame, inPoint + 1) };
	}

	return { inPoint, outPoint };
}
