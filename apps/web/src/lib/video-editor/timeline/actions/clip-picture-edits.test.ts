import { beforeEach, expect, it, afterEach, describe } from 'vitest';
import { createDefaultTracks } from '../../project/defaults';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { animationKeyframeApplications, retimeAnimationApplication } from './keyframes';
import { applyMotionPreset } from './motion-presets';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { crossesOrientation, reframeItems } from './reframe';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../../project/types';
import { enhancedClipPatch } from './replace-clip-media';

describe('entrance and exit motion', () => {
	const FPS = 30;

	beforeEach(() => {
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
		timelineStore.setAll({
			fps: FPS,
			tracks: createDefaultTracks(),
			items: [
				{
					id: 'title',
					type: 'text',
					trackId: 'track-video-main',
					label: 'Title',
					text: 'Hello',
					from: 0,
					durationInFrames: 90,
					transform: { x: 0, y: 0, width: 800, height: 200, rotation: 0, opacity: 1 }
				}
			]
		});
	});

	function applied() {
		const item = timelineStore.itemById.get('title')!;
		return animationKeyframeApplications([item]);
	}

	it('changes the curve and length of an applied entrance in one undoable edit', () => {
		expect(
			applyMotionPreset({
				itemIds: ['title'],
				presetId: 'slide-in-left',
				mode: 'replace',
				frameWidth: 1920,
				frameHeight: 1080,
				fps: FPS
			}).ok
		).toBe(true);
		const [before] = applied();
		expect(before?.firstFrame).toBe(0);
		expect(before?.segmentCount).toBeGreaterThan(0);

		expect(
			retimeAnimationApplication(['title'], before!.applicationId, {
				easing: { type: 'overshoot' },
				durationFrames: 24
			})
		).toBe(true);
		const [after] = applied();
		// The entrance still starts at the in point and now lasts 24 frames.
		expect(after).toMatchObject({ firstFrame: 0, lastFrame: 24, easing: 'overshoot' });
		expect(after?.mixedEasing).toBe(false);

		commandHistory.undo();
		expect(applied()[0]).toMatchObject({
			firstFrame: before!.firstFrame,
			lastFrame: before!.lastFrame,
			easing: before!.easing
		});
	});

	it('names a fresh slide entrance by its motion curve, not Mixed', () => {
		applyMotionPreset({
			itemIds: ['title'],
			presetId: 'slide-in-right',
			mode: 'replace',
			frameWidth: 1920,
			frameHeight: 1080,
			fps: FPS
		});
		// The preset moves on a snappy spring and fades opacity on a plain snappy curve.
		expect(applied()[0]).toMatchObject({ easing: 'snappy-spring', mixedEasing: false });
	});

	it('keeps an exit ending at the out point when it gets longer', () => {
		applyMotionPreset({
			itemIds: ['title'],
			presetId: 'fade-out',
			mode: 'replace',
			frameWidth: 1920,
			frameHeight: 1080,
			fps: FPS
		});
		const [exit] = applied();
		expect(exit?.lastFrame).toBe(89);
		retimeAnimationApplication(['title'], exit!.applicationId, { durationFrames: 30 });
		expect(applied()[0]).toMatchObject({ firstFrame: 59, lastFrame: 89 });
	});
});

describe('reframeItems', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		sequenceStore.reset();
		sequenceStore._setRootResolution({ width: 1080, height: 1920, fps: 30 });
		timelineStore.setAll({
			fps: 30,
			currentFrame: 0,
			tracks: [
				{
					id: 'v1',
					name: 'Visual 1',
					kind: 'video',
					height: 64,
					locked: false,
					visible: true,
					muted: false,
					solo: false,
					order: 0
				}
			],
			items: [
				{
					id: 'talk',
					type: 'video',
					trackId: 'v1',
					from: 0,
					durationInFrames: 300,
					label: 'Talk',
					mediaId: 'talk',
					sourceWidth: 1920,
					sourceHeight: 1080,
					transform: { x: 120, y: -40, width: 960, height: 540 }
				},
				{
					id: 'title',
					type: 'text',
					trackId: 'v1',
					from: 300,
					durationInFrames: 90,
					label: 'Title',
					text: 'Clean'
				}
			]
		});
	});

	afterEach(() => {
		sequenceStore.reset();
		sequenceStore._setRootResolution({ width: 1920, height: 1080, fps: 30 });
	});

	it('fills a vertical canvas with a landscape talk, centred, in one undo step', () => {
		expect(reframeItems('fill')).toBe(1);
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({
			x: 0,
			y: 0,
			width: 3413,
			height: 1920
		});
		expect(timelineStore.itemById.get('title')?.transform).toBeUndefined();
		commandHistory.undo();
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({ x: 120, width: 960 });
	});

	it('keeps the whole video inside the frame', () => {
		expect(reframeItems('fit', ['talk'])).toBe(1);
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({
			width: 1080,
			height: 608
		});
	});

	it('fits with a muted blurred fill backdrop on a lower track in one undo step', () => {
		timelineStore._updateItems([
			{
				id: 'talk',
				patch: {
					demo: { role: 'screen', framing: 'follow-focus' },
					clipShadow: { color: '#000000', blur: 8, offsetX: 0, offsetY: 4 }
				}
			}
		]);
		expect(reframeItems('fit-blur', ['talk'])).toBe(1);
		const talk = timelineStore.itemById.get('talk')!;
		expect(talk.transform).toMatchObject({ x: 0, y: 0, width: 1080, height: 608 });
		const backdrop = timelineStore.items.find(
			(item) => item.id !== 'talk' && item.mediaId === 'talk'
		);
		expect(backdrop).toBeDefined();
		expect(backdrop?.demo).toBeUndefined();
		expect(backdrop?.clipShadow).toBeUndefined();
		expect(backdrop?.transform).toMatchObject({ x: 0, y: 0, width: 3413, height: 1920 });
		expect(backdrop?.audioDetached).toBe(true);
		expect(
			backdrop?.effects?.some(
				(effect) => effect.type === 'gpu' && effect.effectId === 'gpu-gaussian-blur'
			)
		).toBe(true);
		const talkTrack = timelineStore.tracks.find((track) => track.id === talk.trackId)!;
		const backdropTrack = timelineStore.tracks.find((track) => track.id === backdrop!.trackId)!;
		expect(backdropTrack.order).toBeGreaterThan(talkTrack.order);
		reframeItems('fit-blur', ['talk']);
		expect(timelineStore.items.filter((item) => item.mediaId === 'talk')).toHaveLength(2);
		commandHistory.undo();
		expect(timelineStore.items.filter((item) => item.mediaId === 'talk')).toHaveLength(1);
	});
});

describe('crossesOrientation', () => {
	it('flags landscape footage in a vertical frame and the reverse, but not near-square sources', () => {
		const vertical = { width: 1080, height: 1920 };
		const landscape = { width: 1920, height: 1080 };
		expect(crossesOrientation(landscape, vertical)).toBe(true);
		expect(crossesOrientation(vertical, landscape)).toBe(true);
		expect(crossesOrientation(landscape, landscape)).toBe(false);
		expect(crossesOrientation({ width: 1080, height: 1080 }, vertical)).toBe(false);
		expect(crossesOrientation({ width: 1080, height: 1350 }, landscape)).toBe(true);
	});
});

describe('replacing source media', () => {
	const clip: TimelineItem = {
		id: 'clip',
		type: 'video',
		trackId: 'v1',
		mediaId: 'source',
		label: 'Tram',
		from: 0,
		durationInFrames: 90,
		sourceFps: 30,
		sourceStart: 45,
		sourceEnd: 135,
		sourceWidth: 1280,
		sourceHeight: 720,
		crop: { top: 10, right: 0, bottom: 20, left: 40, softness: 2 },
		keyframes: { cropLeft: { frames: [0, 30], values: [40, 80] } }
	};

	function rendered(patch: Partial<MediaMetadata>): MediaMetadata {
		return {
			id: 'enhanced',
			storageType: 'workspace',
			fileName: 'tram (2560x1440).mp4',
			fileSize: 1,
			mimeType: 'video/mp4',
			duration: 10,
			width: 1280,
			height: 720,
			fps: 30,
			codec: 'avc1',
			bitrate: 0,
			tags: [],
			...patch
		};
	}

	it('keeps the same picture on an upscaled copy by scaling crop pixels with the frame', () => {
		const patch = enhancedClipPatch(clip, rendered({ width: 2560, height: 1440 }), 30);

		expect(patch).toMatchObject({
			mediaId: 'enhanced',
			sourceStart: 45,
			sourceEnd: 135,
			sourceWidth: 2560,
			sourceHeight: 1440,
			crop: { top: 20, right: 0, bottom: 40, left: 80, softness: 4 }
		});
		expect(patch.keyframes?.cropLeft?.values).toEqual([80, 160]);
	});

	it('keeps the same moment on a smoother copy by converting source frames to the new rate', () => {
		const patch = enhancedClipPatch(clip, rendered({ fps: 60 }), 30);

		// 1.5 s to 4.5 s of the source, now counted at 60 fps.
		expect(patch).toMatchObject({
			sourceFps: 60,
			sourceStart: 90,
			sourceEnd: 270,
			sourceDuration: 600
		});
		expect(patch.crop).toEqual(clip.crop);
	});
});
