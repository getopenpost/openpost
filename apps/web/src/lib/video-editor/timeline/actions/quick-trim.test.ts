import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import {
	addRange,
	complementRanges,
	isWholeSource,
	keptRanges,
	setKeptRanges,
	subtractRange
} from './quick-trim';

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
