import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types';
import { isPlainItem } from '../media/picture-layers';
import { unmodifiedVideo } from './instant-plan';
import { hasUnknownItemFields, isSdrBt709Limited } from './item-safety';

const MEDIA: MediaMetadata = {
	id: 'm1',
	storageType: 'workspace',
	fileName: 'clip.mp4',
	fileSize: 1_000_000,
	mimeType: 'video/mp4',
	duration: 10,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'avc',
	bitrate: 6_000_000,
	audioCodec: 'aac',
	hasAudio: true,
	tags: []
};

const BASE_CLIP: TimelineItem = {
	id: 'c1',
	trackId: 'v1',
	from: 0,
	durationInFrames: 120,
	label: 'Clip',
	type: 'video',
	mediaId: 'm1',
	sourceStart: 0,
	sourceEnd: 120,
	sourceFps: 30
};

describe('item safety checks', () => {
	it('accepts standard unmodified clips and plain covers', () => {
		expect(hasUnknownItemFields(BASE_CLIP)).toBe(false);
		expect(unmodifiedVideo(BASE_CLIP, MEDIA)).toBe(true);
		expect(
			isPlainItem({
				id: 't1',
				trackId: 'v2',
				from: 0,
				durationInFrames: 60,
				label: 'Title',
				type: 'text',
				text: 'Hello'
			})
		).toBe(true);
	});

	it('refuses unknown fields such as hide and steady on video clips and covers', () => {
		const withHide = { ...BASE_CLIP, hide: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] } as TimelineItem;
		const withSteady = { ...BASE_CLIP, steady: { strength: 0.5 } } as TimelineItem;
		const withFutureTransform = {
			...BASE_CLIP,
			transform: { x: 0, y: 0, skewX: 12 } as TimelineItem['transform']
		};
		const coverWithHide = {
			id: 't1',
			trackId: 'v2',
			from: 0,
			durationInFrames: 60,
			label: 'Title',
			type: 'text' as const,
			text: 'Hello',
			hide: [{ x: 0, y: 0, w: 1, h: 1 }]
		} as TimelineItem;

		expect(hasUnknownItemFields(withHide)).toBe(true);
		expect(hasUnknownItemFields(withSteady)).toBe(true);
		expect(hasUnknownItemFields(withFutureTransform)).toBe(true);
		expect(unmodifiedVideo(withHide, MEDIA)).toBe(false);
		expect(unmodifiedVideo(withSteady, MEDIA)).toBe(false);
		expect(unmodifiedVideo(withFutureTransform, MEDIA)).toBe(false);
		expect(isPlainItem(coverWithHide)).toBe(false);
	});

	it('ignores undefined unknown keys while refusing defined ones', () => {
		const withUndefined = { ...BASE_CLIP, steady: undefined } as TimelineItem;
		expect(hasUnknownItemFields(withUndefined)).toBe(false);
		expect(unmodifiedVideo(withUndefined, MEDIA)).toBe(true);
	});

	it('accepts BT.709 limited SDR and refuses HDR, BT.2020, BT.601 and full range', () => {
		expect(isSdrBt709Limited(undefined)).toBe(true);
		expect(isSdrBt709Limited({ fullRange: false, primaries: 1, transfer: 1, matrix: 1 })).toBe(
			true
		);
		expect(isSdrBt709Limited({ fullRange: false, primaries: 2, transfer: 2, matrix: 2 })).toBe(
			true
		);
		// Full range
		expect(isSdrBt709Limited({ fullRange: true, primaries: 1, transfer: 1, matrix: 1 })).toBe(
			false
		);
		// PQ HDR (transfer 16)
		expect(isSdrBt709Limited({ fullRange: false, primaries: 9, transfer: 16, matrix: 9 })).toBe(
			false
		);
		// HLG HDR (transfer 18)
		expect(isSdrBt709Limited({ fullRange: false, primaries: 9, transfer: 18, matrix: 9 })).toBe(
			false
		);
		// 8-bit HLG with unspecified primaries/matrix still refuses on transfer
		expect(isSdrBt709Limited({ fullRange: false, primaries: 2, transfer: 18, matrix: 2 })).toBe(
			false
		);
		// BT.601 matrix
		expect(isSdrBt709Limited({ fullRange: false, primaries: 6, transfer: 6, matrix: 6 })).toBe(
			false
		);
	});
});
