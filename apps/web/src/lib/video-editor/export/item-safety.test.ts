import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem } from '../project/types';
import { isPlainItem } from '../media/picture-layers';
import { unmodifiedVideo } from './instant-plan';
import { hasUnknownItemFields, isSdrBt709Limited } from './item-safety';
import { isFullFrameClip, planSplices, type SpliceSource } from './splice-plan';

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
		// SAFETY: tests intentionally construct items carrying unknown future fields to verify fail-closed rejection.
		const withHide = { ...BASE_CLIP, hide: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] } as TimelineItem;
		// SAFETY: tests intentionally construct items carrying unknown future fields to verify fail-closed rejection.
		const withSteady = { ...BASE_CLIP, steady: { strength: 0.5 } } as TimelineItem;
		const withFutureTransform = {
			...BASE_CLIP,
			// SAFETY: tests intentionally add an unknown transform key to verify fail-closed rejection.
			transform: { x: 0, y: 0, skewX: 12 } as TimelineItem['transform']
		};
		// SAFETY: tests intentionally construct a cover carrying an unknown future field to verify fail-closed rejection.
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
		// SAFETY: tests intentionally attach an undefined unknown key to verify only defined keys trigger fallback.
		const withUndefined = { ...BASE_CLIP, steady: undefined } as TimelineItem;
		expect(hasUnknownItemFields(withUndefined)).toBe(false);
		expect(unmodifiedVideo(withUndefined, MEDIA)).toBe(true);
	});

	it('never copies a clip with stabilization enabled', () => {
		const stabilized: TimelineItem = {
			...BASE_CLIP,
			stabilization: { enabled: true, strength: 0.6, lock: false }
		};
		expect(unmodifiedVideo(stabilized, MEDIA)).toBe(false);
		expect(isFullFrameClip(stabilized, MEDIA, 1920, 1080)).toBe(false);
		expect(isPlainItem(stabilized)).toBe(false);
		expect(planClip(stabilized).some((piece) => piece.splice !== undefined)).toBe(false);
	});

	it('never copies a clip with active hideAreas', () => {
		const hidden: TimelineItem = {
			...BASE_CLIP,
			hideAreas: [
				{
					id: 'h1',
					mode: 'blur',
					strength: 0.7,
					box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
					enabled: true
				}
			]
		};
		expect(unmodifiedVideo(hidden, MEDIA)).toBe(false);
		expect(isFullFrameClip(hidden, MEDIA, 1920, 1080)).toBe(false);
		expect(isPlainItem(hidden)).toBe(false);
		expect(planClip(hidden).some((piece) => piece.splice !== undefined)).toBe(false);
	});

	it('never copies a clip with a moving focus zoom', () => {
		const focusZoom: TimelineItem = {
			...BASE_CLIP,
			demo: {
				role: 'screen',
				framing: 'fit',
				focus: [
					{
						id: 'z1',
						start: 0.5,
						end: 3.0,
						target: { x: 0.35, y: 0.4 },
						zoom: 1.8,
						motion: 'smooth',
						mode: 'auto'
					}
				]
			}
		};
		const followFocus: TimelineItem = {
			...BASE_CLIP,
			demo: { role: 'screen', framing: 'follow-focus' }
		};
		expect(unmodifiedVideo(focusZoom, MEDIA)).toBe(false);
		expect(isFullFrameClip(focusZoom, MEDIA, 1920, 1080)).toBe(false);
		expect(planClip(focusZoom).some((piece) => piece.splice !== undefined)).toBe(false);
		expect(unmodifiedVideo(followFocus, MEDIA)).toBe(false);
		expect(isFullFrameClip(followFocus, MEDIA, 1920, 1080)).toBe(false);
		expect(planClip(followFocus).some((piece) => piece.splice !== undefined)).toBe(false);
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

function planClip(item: TimelineItem) {
	const times = Array.from({ length: 300 }, (_, i) => i / 30);
	const keyframes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
	const sources = new Map<string, SpliceSource>([
		['m1', { input: 1, editable: true, times, keyframes }]
	]);
	const project: Project = {
		id: 'p1',
		name: '',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 4,
		metadata: { width: 1920, height: 1080, fps: 30 },
		timeline: {
			tracks: [
				{
					id: 'v1',
					name: 'Video',
					kind: 'video',
					order: 0,
					height: 60,
					muted: false,
					locked: false,
					visible: true,
					solo: false
				}
			],
			items: [item]
		}
	};
	return planSplices({
		project,
		media: new Map([['m1', MEDIA]]),
		sources,
		startFrame: 0,
		totalFrames: 120,
		burnSubtitles: true
	});
}
