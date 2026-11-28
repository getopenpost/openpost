/*
 * Smart trim zones: the pointer position on a clip edge chooses trim, ripple
 * or roll without switching tools. The thin band at a cut between touching
 * clips rolls the cut; the rest of the edge zone trims, or ripples when the
 * caller prefers ripple (OpenPost: the lower half of the clip) or a
 * transition bridges the edge. The current intent is retained for a couple of
 * pixels so the cursor does not flicker at zone borders.
 *
 * Adapted from FreeCut (MIT), src/features/timeline/utils/smart-trim-zones.ts.
 */

export type SmartTrimIntent =
	| 'trim-start'
	| 'trim-end'
	| 'ripple-start'
	| 'ripple-end'
	| 'roll-start'
	| 'roll-end'
	| null;

export const SMART_TRIM_EDGE_ZONE_PX = 12;
export const SMART_TRIM_ROLL_ZONE_PX = 4;
export const SMART_TRIM_RETENTION_PX = 2;

export interface ResolveSmartTrimIntentParams {
	/** Pointer x relative to the clip's left edge. */
	x: number;
	width: number;
	hasLeftNeighbor: boolean;
	hasRightNeighbor: boolean;
	hasStartBridge?: boolean;
	hasEndBridge?: boolean;
	preferRippleOuterEdges?: boolean;
	currentIntent?: SmartTrimIntent;
	edgeZonePx?: number;
	rollZonePx?: number;
	retentionPx?: number;
}

export function resolveSmartTrimIntent({
	x,
	width,
	hasLeftNeighbor,
	hasRightNeighbor,
	hasStartBridge = false,
	hasEndBridge = false,
	preferRippleOuterEdges = false,
	currentIntent = null,
	edgeZonePx = SMART_TRIM_EDGE_ZONE_PX,
	rollZonePx = SMART_TRIM_ROLL_ZONE_PX,
	retentionPx = SMART_TRIM_RETENTION_PX
}: ResolveSmartTrimIntentParams): SmartTrimIntent {
	if (width <= 0) return null;
	// Narrow clips keep a usable body for moving.
	const zone = Math.min(edgeZonePx, width / 3);

	const outerIntent = (edge: 'start' | 'end'): SmartTrimIntent => {
		if (edge === 'start') {
			return preferRippleOuterEdges || hasStartBridge ? 'ripple-start' : 'trim-start';
		}
		return preferRippleOuterEdges || hasEndBridge ? 'ripple-end' : 'trim-end';
	};

	const distanceToStart = Math.max(0, x);
	const distanceToEnd = Math.max(0, width - x);

	if (
		currentIntent === 'roll-start' ||
		currentIntent === 'trim-start' ||
		currentIntent === 'ripple-start'
	) {
		if (distanceToStart <= zone + retentionPx && distanceToStart <= distanceToEnd + retentionPx) {
			if (
				hasLeftNeighbor &&
				currentIntent === 'roll-start' &&
				distanceToStart <= rollZonePx + retentionPx
			) {
				return 'roll-start';
			}
			if (
				hasLeftNeighbor &&
				currentIntent !== 'roll-start' &&
				distanceToStart <= Math.max(2, rollZonePx - 2)
			) {
				return 'roll-start';
			}
			return outerIntent('start');
		}
	}

	if (
		currentIntent === 'roll-end' ||
		currentIntent === 'trim-end' ||
		currentIntent === 'ripple-end'
	) {
		if (distanceToEnd <= zone + retentionPx && distanceToEnd <= distanceToStart + retentionPx) {
			if (
				hasRightNeighbor &&
				currentIntent === 'roll-end' &&
				distanceToEnd <= rollZonePx + retentionPx
			) {
				return 'roll-end';
			}
			if (
				hasRightNeighbor &&
				currentIntent !== 'roll-end' &&
				distanceToEnd <= Math.max(2, rollZonePx - 2)
			) {
				return 'roll-end';
			}
			return outerIntent('end');
		}
	}

	const closestEdge = distanceToStart <= distanceToEnd ? 'start' : 'end';
	const closestDistance = closestEdge === 'start' ? distanceToStart : distanceToEnd;
	if (closestDistance > zone) return null;
	if (closestEdge === 'start') {
		return hasLeftNeighbor && closestDistance <= rollZonePx ? 'roll-start' : outerIntent('start');
	}
	return hasRightNeighbor && closestDistance <= rollZonePx ? 'roll-end' : outerIntent('end');
}

export function smartTrimIntentToHandle(intent: SmartTrimIntent): 'start' | 'end' | null {
	if (intent === 'trim-start' || intent === 'ripple-start' || intent === 'roll-start') {
		return 'start';
	}
	if (intent === 'trim-end' || intent === 'ripple-end' || intent === 'roll-end') return 'end';
	return null;
}

export function smartTrimIntentToMode(intent: SmartTrimIntent): 'roll' | 'ripple' | null {
	if (intent === 'roll-start' || intent === 'roll-end') return 'roll';
	if (intent === 'ripple-start' || intent === 'ripple-end') return 'ripple';
	return null;
}

/** The CSS cursor for an intent: trim, ripple and roll each read differently. */
export function smartTrimCursor(intent: SmartTrimIntent): string | null {
	switch (intent) {
		case 'trim-start':
		case 'trim-end':
			return 'ew-resize';
		case 'ripple-start':
			return 'w-resize';
		case 'ripple-end':
			return 'e-resize';
		case 'roll-start':
		case 'roll-end':
			return 'col-resize';
		default:
			return null;
	}
}
