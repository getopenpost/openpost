// Adapted from FreeCut (MIT), src/features/timeline/utils/smart-trim-zones.test.ts.
import { describe, expect, it } from 'vitest';
import {
	resolveSmartTrimIntent,
	SMART_TRIM_EDGE_ZONE_PX,
	SMART_TRIM_RETENTION_PX,
	SMART_TRIM_ROLL_ZONE_PX
} from './smart-trim-zones';

const width = 120;

describe('smart trim zones', () => {
	it('rolls on the inner cut band when a neighbour touches the edge', () => {
		expect(
			resolveSmartTrimIntent({
				x: SMART_TRIM_ROLL_ZONE_PX - 1,
				width,
				hasLeftNeighbor: true,
				hasRightNeighbor: false
			})
		).toBe('roll-start');
		expect(
			resolveSmartTrimIntent({
				x: width - (SMART_TRIM_ROLL_ZONE_PX - 1),
				width,
				hasLeftNeighbor: false,
				hasRightNeighbor: true
			})
		).toBe('roll-end');
	});

	it('trims on the outer edge band and ripples when ripple is preferred', () => {
		const x = SMART_TRIM_ROLL_ZONE_PX + 2;
		expect(
			resolveSmartTrimIntent({ x, width, hasLeftNeighbor: true, hasRightNeighbor: false })
		).toBe('trim-start');
		expect(
			resolveSmartTrimIntent({
				x,
				width,
				hasLeftNeighbor: true,
				hasRightNeighbor: false,
				preferRippleOuterEdges: true
			})
		).toBe('ripple-start');
		expect(
			resolveSmartTrimIntent({
				x: width - x,
				width,
				hasLeftNeighbor: false,
				hasRightNeighbor: true,
				hasEndBridge: true
			})
		).toBe('ripple-end');
	});

	it('trims instead of rolling at a free edge', () => {
		expect(
			resolveSmartTrimIntent({ x: 1, width, hasLeftNeighbor: false, hasRightNeighbor: false })
		).toBe('trim-start');
	});

	it('leaves the clip body for moving', () => {
		expect(
			resolveSmartTrimIntent({
				x: SMART_TRIM_EDGE_ZONE_PX + 1,
				width,
				hasLeftNeighbor: true,
				hasRightNeighbor: true
			})
		).toBeNull();
		expect(
			resolveSmartTrimIntent({ x: 10, width: 24, hasLeftNeighbor: false, hasRightNeighbor: false })
		).toBeNull();
	});

	it('keeps the current intent within the retention band', () => {
		expect(
			resolveSmartTrimIntent({
				x: SMART_TRIM_EDGE_ZONE_PX + SMART_TRIM_RETENTION_PX,
				width,
				hasLeftNeighbor: false,
				hasRightNeighbor: false,
				currentIntent: 'trim-start'
			})
		).toBe('trim-start');
		expect(
			resolveSmartTrimIntent({
				x: SMART_TRIM_ROLL_ZONE_PX + SMART_TRIM_RETENTION_PX,
				width,
				hasLeftNeighbor: true,
				hasRightNeighbor: false,
				currentIntent: 'roll-start'
			})
		).toBe('roll-start');
	});
});
