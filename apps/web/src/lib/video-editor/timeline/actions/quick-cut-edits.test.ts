import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineTrack, TimelineItem } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { trimAudioToPicture } from './audio-tail';
import { createDefaultTracks } from '#lib/video-editor/project/defaults.ts';
import { extractRange, setClipsDisabled } from './cut-edits';
import { applyKeyframeCuts, keyframeFramesForItem } from './keyframe-cuts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	addRange,
	complementRanges,
	isWholeSource,
	keptRanges,
	setKeptRanges,
	subtractRange
} from './quick-trim';

describe('audio tail trimming', () => {
	function track(id: string, kind: 'video' | 'audio', order: number): TimelineTrack {
		return {
			id,
			name: id,
			kind,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order
		};
	}

	describe('trimAudioToPicture', () => {
		beforeEach(() => {
			commandHistory.clearHistory();
			timelineStore.setAll({
				fps: 30,
				currentFrame: 0,
				tracks: [track('v1', 'video', 0), track('a1', 'audio', 1)],
				items: [
					{
						id: 'talk',
						type: 'image',
						trackId: 'v1',
						from: 0,
						durationInFrames: 1050,
						label: 'Talk',
						mediaId: 'talk'
					},
					{
						id: 'music',
						type: 'audio',
						trackId: 'a1',
						from: 0,
						durationInFrames: 1800,
						label: 'Music',
						mediaId: 'music',
						sourceStart: 0,
						sourceEnd: 1800,
						sourceDuration: 1800
					},
					{
						id: 'sting',
						type: 'audio',
						trackId: 'a1',
						from: 1800,
						durationInFrames: 60,
						label: 'Sting',
						mediaId: 'sting',
						sourceStart: 0,
						sourceEnd: 60,
						sourceDuration: 60
					}
				]
			});
		});

		it('ends audio at the last frame of picture in one undo step', () => {
			expect(trimAudioToPicture()).toBe(true);
			expect(timelineStore.itemById.get('music')).toMatchObject({
				from: 0,
				durationInFrames: 1050
			});
			expect(timelineStore.itemById.has('sting')).toBe(false);
			expect(timelineStore.itemById.get('talk')?.durationInFrames).toBe(1050);

			commandHistory.undo();
			expect(timelineStore.itemById.get('music')?.durationInFrames).toBe(1800);
			expect(timelineStore.itemById.has('sting')).toBe(true);
			expect(trimAudioToPicture()).toBe(true);
			expect(trimAudioToPicture()).toBe(false);
		});
	});
});

describe('keyframe cuts', () => {
	function clip(overrides: Partial<TimelineItem>): TimelineItem {
		return {
			id: 'clip',
			trackId: 'track-video-main',
			from: 0,
			durationInFrames: 60,
			label: 'Clip',
			type: 'video',
			mediaId: 'media',
			sourceStart: 0,
			sourceEnd: 60,
			sourceDuration: 900,
			sourceFps: 30,
			...overrides
		};
	}

	function spans(): Array<[string, number, number, number]> {
		return timelineStore.items
			.filter((item) => item.trackId === 'track-video-main')
			.toSorted((left, right) => left.from - right.from)
			.map((item) => [item.id, item.from, item.durationInFrames, item.sourceStart ?? 0]);
	}

	beforeEach(() => {
		timelineStore.__resetForTesting();
		timelineStore._setTracks(createDefaultTracks());
		commandHistory.clearHistory();
	});

	describe('applyKeyframeCuts', () => {
		it('moves each cut to its keyframe and ripples later clips, as one undo entry', () => {
			// Three cuts of one 30 fps source: 3.0-8.0 s, 12.5-17.0 s and 22.3-28.0 s.
			timelineStore._setItems([
				clip({ id: 'a', from: 0, durationInFrames: 150, sourceStart: 90, sourceEnd: 240 }),
				clip({ id: 'b', from: 150, durationInFrames: 135, sourceStart: 375, sourceEnd: 510 }),
				clip({ id: 'c', from: 285, durationInFrames: 171, sourceStart: 669, sourceEnd: 840 })
			]);
			const result = applyKeyframeCuts([
				// a starts 1 s after the 2.0 s keyframe; b starts 0.5 s after 12.0 s.
				{ itemId: 'a', edge: 'start', sourceSeconds: 2, deltaFrames: -30, deltaSeconds: -1 },
				{ itemId: 'b', edge: 'start', sourceSeconds: 12, deltaFrames: -15, deltaSeconds: -0.5 }
			]);

			expect(result.ok).toBe(true);
			expect(spans()).toEqual([
				['a', 0, 180, 60],
				['b', 180, 150, 360],
				['c', 330, 171, 669]
			]);
			commandHistory.undo();
			expect(spans()).toEqual([
				['a', 0, 150, 90],
				['b', 150, 135, 375],
				['c', 285, 171, 669]
			]);
		});

		it('shortens a clip when its start moves to the next keyframe', () => {
			timelineStore._setItems([
				clip({ id: 'a', from: 0, durationInFrames: 90, sourceStart: 50, sourceEnd: 140 }),
				clip({ id: 'b', from: 90, durationInFrames: 30, sourceStart: 300, sourceEnd: 330 })
			]);
			applyKeyframeCuts([
				{ itemId: 'a', edge: 'start', sourceSeconds: 2, deltaFrames: 10, deltaSeconds: 1 / 3 }
			]);
			expect(spans()).toEqual([
				['a', 0, 80, 60],
				['b', 80, 30, 300]
			]);
		});

		it('reports nothing to snap when every cut already sits on a keyframe', () => {
			timelineStore._setItems([clip({ id: 'a' })]);
			expect(
				applyKeyframeCuts([
					{ itemId: 'a', edge: 'start', sourceSeconds: 0, deltaFrames: 0, deltaSeconds: 0 }
				])
			).toEqual({ ok: false, code: 'nothing-to-snap' });
		});
	});

	describe('keyframeFramesForItem', () => {
		it('places source keyframes on the timeline inside the clip only', () => {
			const item = clip({ from: 100, durationInFrames: 120, sourceStart: 60, sourceEnd: 180 });
			expect(keyframeFramesForItem(item, { keyframeTimestamps: [0, 2, 4, 6, 8] }, 30)).toEqual([
				100, 160, 220
			]);
			expect(
				keyframeFramesForItem({ ...item, speed: 2 }, { keyframeTimestamps: [2, 4] }, 30)
			).toEqual([]);
		});
	});

	describe('extractRange', () => {
		it('removes the marked range from every track and closes it', () => {
			timelineStore._setItems([
				clip({ id: 'v', from: 0, durationInFrames: 300, sourceStart: 0, sourceEnd: 300 }),
				clip({
					id: 'music',
					type: 'audio',
					trackId: 'track-audio',
					from: 0,
					durationInFrames: 300,
					sourceEnd: 300
				})
			]);
			timelineStore._setInPoint(60);
			timelineStore._setOutPoint(120);

			const result = extractRange({ startFrame: 60, endFrame: 120 });

			expect(result.ok).toBe(true);
			const video = timelineStore.items
				.filter((item) => item.trackId === 'track-video-main')
				.toSorted((left, right) => left.from - right.from)
				.map((item) => [item.from, item.durationInFrames, item.sourceStart]);
			expect(video).toEqual([
				[0, 60, 0],
				[60, 180, 120]
			]);
			expect(timelineStore.maxItemEndFrame).toBe(240);
			expect(timelineStore.inPoint).toBeNull();
			commandHistory.undo();
			expect(timelineStore.items).toHaveLength(2);
			expect(timelineStore.inPoint).toBe(60);
		});

		it('changes nothing when the range is empty', () => {
			timelineStore._setItems([clip({ from: 200 })]);
			expect(extractRange({ startFrame: 0, endFrame: 100 })).toEqual({
				ok: false,
				code: 'nothing-removed'
			});
			expect(commandHistory.canUndo).toBe(false);
		});
	});

	describe('setClipsDisabled', () => {
		it('toggles clips and their linked audio together', () => {
			timelineStore._setItems([
				clip({ id: 'video', linkedGroupId: 'pair' }),
				clip({ id: 'audio', type: 'audio', trackId: 'track-audio', linkedGroupId: 'pair' })
			]);
			expect(setClipsDisabled({ itemIds: ['video'] })).toMatchObject({ ok: true, disabled: true });
			expect(timelineStore.items.map((item) => item.disabled)).toEqual([true, true]);
			setClipsDisabled({ itemIds: ['audio'] });
			expect(timelineStore.items.every((item) => !item.disabled)).toBe(true);
		});
	});
});

describe('Quick Trim ranges', () => {
	const talk = {
		id: 'talk',
		storageType: 'workspace',
		fileName: 'talk-1080p.mp4',
		fileSize: 14_000_000,
		mimeType: 'video/mp4',
		duration: 36,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 3_000_000,
		audioCodec: 'aac',
		tags: ['video']
	} satisfies MediaMetadata;

	describe('quick trim ranges', () => {
		it('keeps ranges sorted and merged, and removes the gaps between them', () => {
			const kept = [
				{ start: 24, end: 30 },
				{ start: 2, end: 8 }
			];
			const three = addRange(addRange([], kept[0]!, 36), kept[1]!, 36);
			expect(addRange(three, { start: 12, end: 18 }, 36)).toEqual([
				{ start: 2, end: 8 },
				{ start: 12, end: 18 },
				{ start: 24, end: 30 }
			]);
			expect(addRange(three, { start: 7, end: 25 }, 36)).toEqual([{ start: 2, end: 30 }]);
			expect(complementRanges(three, 36)).toEqual([
				{ start: 0, end: 2 },
				{ start: 8, end: 24 },
				{ start: 30, end: 36 }
			]);
		});

		it('removes a range from the middle of a kept one', () => {
			expect(subtractRange([{ start: 0, end: 36 }], { start: 8, end: 12 }, 36)).toEqual([
				{ start: 0, end: 8 },
				{ start: 12, end: 36 }
			]);
			expect(isWholeSource([{ start: 0, end: 36 }], 36)).toBe(true);
			expect(isWholeSource([{ start: 0, end: 30 }], 36)).toBe(false);
		});
	});

	describe('setKeptRanges', () => {
		beforeEach(() => {
			commandHistory.clearHistory();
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
						id: 'whole',
						type: 'video',
						trackId: 'v1',
						from: 0,
						durationInFrames: 1080,
						label: talk.fileName,
						mediaId: talk.id,
						sourceStart: 0,
						sourceEnd: 1080,
						sourceFps: 30
					}
				]
			});
		});

		it('lays the kept ranges back to back on V1 in one undo step', () => {
			const ranges = [
				{ start: 2, end: 8 },
				{ start: 12, end: 18 },
				{ start: 24, end: 30 }
			];
			expect(setKeptRanges(talk, ranges)).toBe(true);
			const kept = keptRanges(talk.id);
			expect(kept.map(({ start, end, from }) => ({ start, end, from }))).toEqual([
				{ start: 2, end: 8, from: 0 },
				{ start: 12, end: 18, from: 180 },
				{ start: 24, end: 30, from: 360 }
			]);
			expect(timelineStore.items).toHaveLength(3);
			commandHistory.undo();
			expect(timelineStore.items.map((item) => item.id)).toEqual(['whole']);
		});
	});
});
