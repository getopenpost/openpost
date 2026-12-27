import { describe, expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import {
	buildShapeMaskTrackIndex,
	clippedItemIdsForMask,
	doesShapeMaskAffectTrack,
	shapeMasksForTrack
} from './masks';
import { buildShapeMaskPatch } from './mask-actions';

function makeTrack(id: string, order: number, extra: Partial<TimelineTrack> = {}): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order,
		...extra
	};
}

function makeMask(id: string, trackId: string, extra: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		trackId,
		from: 0,
		durationInFrames: 90,
		label: id,
		type: 'shape',
		shapeType: 'circle',
		isMask: true,
		maskType: 'clip',
		...extra
	};
}

function makeClip(id: string, trackId: string, extra: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		trackId,
		from: 0,
		durationInFrames: 90,
		label: id,
		type: 'video',
		...extra
	};
}

describe('shape mask scope rules', () => {
	it('clips every lower track when maskScope is absent and only the next picture track when maskScope is layer', () => {
		const tracks = [makeTrack('v3', 0), makeTrack('v2', 1), makeTrack('v1', 2)];
		const index = buildShapeMaskTrackIndex(tracks);
		const allMask = makeMask('m-all', 'v3');
		const layerMask = makeMask('m-layer', 'v3', { maskScope: 'layer' });

		expect(doesShapeMaskAffectTrack(allMask, 'v3', index)).toBe(false);
		expect(doesShapeMaskAffectTrack(allMask, 'v2', index)).toBe(true);
		expect(doesShapeMaskAffectTrack(allMask, 'v1', index)).toBe(true);

		expect(doesShapeMaskAffectTrack(layerMask, 'v3', index)).toBe(false);
		expect(doesShapeMaskAffectTrack(layerMask, 'v2', index)).toBe(true);
		expect(doesShapeMaskAffectTrack(layerMask, 'v1', index)).toBe(false);
	});

	it('keeps targeting a hidden or empty picture track between the mask and lower clips', () => {
		const tracks = [
			makeTrack('v3', 0),
			makeTrack('v2-hidden', 1, { visible: false }),
			makeTrack('v1-webcam', 2)
		];
		const index = buildShapeMaskTrackIndex(tracks);
		const layerMask = makeMask('m-layer', 'v3', { maskScope: 'layer' });

		expect(doesShapeMaskAffectTrack(layerMask, 'v2-hidden', index)).toBe(true);
		expect(doesShapeMaskAffectTrack(layerMask, 'v1-webcam', index)).toBe(false);

		const webcam = makeClip('webcam', 'v1-webcam');
		const hiddenGraphic = makeClip('graphic', 'v2-hidden');
		expect(clippedItemIdsForMask(layerMask, [layerMask, hiddenGraphic, webcam], tracks)).toEqual(
			[]
		);
	});

	it('skips audio tracks and group rows when finding the next picture track', () => {
		const tracks = [
			makeTrack('v3', 0),
			makeTrack('a1', 1, { kind: 'audio' }),
			makeTrack('group-1', 2, { isGroup: true, kind: undefined }),
			makeTrack('v2', 3, { parentTrackId: 'group-1' }),
			makeTrack('v1', 4)
		];
		const index = buildShapeMaskTrackIndex(tracks);
		const layerMask = makeMask('m-layer', 'v3', { maskScope: 'layer' });

		expect(doesShapeMaskAffectTrack(layerMask, 'a1', index)).toBe(false);
		expect(doesShapeMaskAffectTrack(layerMask, 'group-1', index)).toBe(false);
		expect(doesShapeMaskAffectTrack(layerMask, 'v2', index)).toBe(true);
		expect(doesShapeMaskAffectTrack(layerMask, 'v1', index)).toBe(false);
	});

	it('combines stacked global and single-layer masks per track', () => {
		const tracks = [makeTrack('v4', 0), makeTrack('v3', 1), makeTrack('v2', 2), makeTrack('v1', 3)];
		const index = buildShapeMaskTrackIndex(tracks);
		const globalMask = makeMask('m-global', 'v4');
		const layerMask = makeMask('m-layer', 'v3', { maskScope: 'layer' });
		const masks = [globalMask, layerMask];

		expect(shapeMasksForTrack(masks, 'v3', index).map((m) => m.id)).toEqual(['m-global']);
		expect(shapeMasksForTrack(masks, 'v2', index).map((m) => m.id)).toEqual([
			'm-global',
			'm-layer'
		]);
		expect(shapeMasksForTrack(masks, 'v1', index).map((m) => m.id)).toEqual(['m-global']);
	});

	it('clips nothing when there is no picture track below the mask', () => {
		const tracks = [makeTrack('v1', 0), makeTrack('a1', 1, { kind: 'audio' })];
		const index = buildShapeMaskTrackIndex(tracks);
		const layerMask = makeMask('m-layer', 'v1', { maskScope: 'layer' });

		expect(index.nextPictureTrackById.get('v1')).toBeUndefined();
		expect(doesShapeMaskAffectTrack(layerMask, 'v1', index)).toBe(false);
		expect(doesShapeMaskAffectTrack(layerMask, 'a1', index)).toBe(false);
		expect(
			clippedItemIdsForMask(
				layerMask,
				[layerMask, makeClip('audio', 'a1', { type: 'audio' })],
				tracks
			)
		).toEqual([]);
	});

	it('reports only overlapping visible picture items on clipped tracks', () => {
		const tracks = [makeTrack('v3', 0), makeTrack('v2', 1), makeTrack('v1', 2)];
		const layerMask = makeMask('m-layer', 'v3', {
			from: 30,
			durationInFrames: 60,
			maskScope: 'layer'
		});
		const graphicOverlap = makeClip('graphic-in', 'v2', { from: 40, durationInFrames: 30 });
		const graphicLater = makeClip('graphic-out', 'v2', { from: 120, durationInFrames: 30 });
		const webcam = makeClip('webcam', 'v1', { from: 0, durationInFrames: 180 });
		const items = [layerMask, graphicOverlap, graphicLater, webcam];

		expect(clippedItemIdsForMask(layerMask, items, tracks)).toEqual(['graphic-in']);

		const allMask = { ...layerMask, maskScope: undefined };
		expect(clippedItemIdsForMask(allMask, items, tracks)).toEqual(['graphic-in', 'webcam']);
	});

	it('builds consistent patches for enabling, feathering, scoping, and disabling masks', () => {
		const shape: TimelineItem = {
			id: 's1',
			trackId: 'v3',
			from: 0,
			durationInFrames: 90,
			label: 'Circle',
			type: 'shape',
			shapeType: 'circle'
		};

		const enabled = buildShapeMaskPatch(shape, {
			enabled: true,
			appliesTo: 'next_layer',
			feather: 16,
			opacity: 75,
			invert: true
		});
		expect(enabled).toEqual({
			isMask: true,
			blendMode: 'normal',
			maskType: 'alpha',
			maskScope: 'layer',
			maskFeather: 16,
			maskOpacity: 75,
			maskInvert: true,
			pathClosed: true
		});

		const alphaDefault = buildShapeMaskPatch(
			{ ...shape, ...enabled, maskType: 'clip', maskFeather: 0 },
			{
				edge: 'alpha'
			}
		);
		expect(alphaDefault).toEqual({ maskType: 'alpha', maskFeather: 10 });

		const disabled = buildShapeMaskPatch({ ...shape, ...enabled }, { enabled: false });
		expect(disabled.isMask).toBe(false);
		expect(disabled.maskScope).toBeUndefined();
		expect(disabled.maskType).toBeUndefined();
		expect(disabled.maskFeather).toBeUndefined();
		expect(disabled.maskOpacity).toBeUndefined();
		expect(disabled.maskInvert).toBeUndefined();
		expect(disabled.blendMode).toBeUndefined();
	});
});
