import { describe, expect, it, afterEach } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { MediaPoolEntry } from '../media/pool.svelte';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { isQuietAt, soundLevels } from '../transcript/sound-levels';
import { checkTimeline } from './check-timeline';
import {
	clearLoadedTimelineCheckMeasurements,
	clipBlackEdgeCacheKey,
	mediaMeasurementFingerprint,
	resolveLoadedTimelineCheckMeasurements,
	setStoredTimelineCheckMeasurements
} from './check-measurements-state';

const tracks: TimelineTrack[] = [
	{
		id: 'v1',
		name: 'V1',
		kind: 'video',
		height: 60,
		order: 0,
		visible: true,
		locked: false,
		muted: false,
		solo: false,
		volume: 1
	},
	{
		id: 'a1',
		name: 'A1',
		kind: 'audio',
		height: 60,
		order: 1,
		visible: true,
		locked: false,
		muted: false,
		solo: false,
		volume: 1
	}
];

function makeMedia(id: string, extra: Partial<MediaMetadata> = {}): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		fileName: `${id}.mp4`,
		fileSize: 1024,
		contentHash: `hash-${id}`,
		mimeType: 'video/mp4',
		duration: 10,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		audioCodec: 'aac',
		hasAudio: true,
		bitrate: 1000,
		tags: [],
		...extra
	};
}

function makeEntry(media: MediaMetadata): MediaPoolEntry {
	return {
		media,
		status: 'ready',
		progress: 1
	};
}

afterEach(() => {
	clearLoadedTimelineCheckMeasurements();
});

describe('timeline.check audio and black-edge measurement integration', () => {
	it('uses measured silences, loudness and black clip edges, and skips unmeasured files', () => {
		const mediaA = makeMedia('m-a');
		const mediaB = makeMedia('m-b');
		const mediaEntries = new Map<string, MediaPoolEntry>([
			['m-a', makeEntry(mediaA)],
			['m-b', makeEntry(mediaB)]
		]);
		const items: TimelineItem[] = [
			{
				id: 'clip-1',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm-a',
				label: 'Intro',
				from: 0,
				durationInFrames: 180,
				sourceStart: 0,
				sourceEnd: 180,
				sourceDuration: 300,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080,
				volume: 1
			},
			{
				id: 'clip-2',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm-b',
				label: 'Body',
				from: 180,
				durationInFrames: 150,
				sourceStart: 0,
				sourceEnd: 150,
				sourceDuration: 300,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080,
				volume: 1
			}
		];

		const report = checkTimeline({
			items,
			tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			sourceSilencesByMedia: new Map([['m-a', [{ start: 1, end: 4 }]]]),
			sourceLoudnessByMedia: new Map([['m-a', -14]]),
			clipBlackEdgesByItem: new Map([['clip-1', { start: true, end: false }]]),
			checks: ['silent_stretches', 'volume_jumps', 'black_frames']
		});

		expect(report.findings.some((f) => f.check === 'silent_stretches')).toBe(true);
		expect(
			report.findings.some(
				(f) => f.check === 'black_frames' && f.details.kind === 'black_frames_clip_start'
			)
		).toBe(true);
		expect(report.skipped.some((s) => s.check === 'silent_stretches')).toBe(true);
		expect(report.skipped.some((s) => s.check === 'volume_jumps')).toBe(true);
		expect(report.skipped.some((s) => s.check === 'black_frames')).toBe(true);
	});

	it('detects volume jumps from measured source loudness even when both clips are at unity fader', () => {
		const mediaA = makeMedia('m-loud');
		const mediaB = makeMedia('m-quiet');
		const mediaEntries = new Map<string, MediaPoolEntry>([
			['m-loud', makeEntry(mediaA)],
			['m-quiet', makeEntry(mediaB)]
		]);
		const items: TimelineItem[] = [
			{
				id: 'clip-loud',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm-loud',
				label: 'Loud',
				from: 0,
				durationInFrames: 90,
				sourceStart: 0,
				sourceEnd: 90,
				sourceDuration: 300,
				sourceFps: 30,
				volume: 1
			},
			{
				id: 'clip-quiet',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm-quiet',
				label: 'Quiet',
				from: 90,
				durationInFrames: 90,
				sourceStart: 0,
				sourceEnd: 90,
				sourceDuration: 300,
				sourceFps: 30,
				volume: 1
			}
		];

		const report = checkTimeline({
			items,
			tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			sourceLoudnessByMedia: new Map([
				['m-loud', -12],
				['m-quiet', -26]
			]),
			checks: ['volume_jumps']
		});

		const jump = report.findings.find((f) => f.check === 'volume_jumps');
		expect(jump).toBeDefined();
		expect(jump!.details).toMatchObject({ kind: 'volume_jumps', deltaDb: '-14.0' });
		expect(report.skipped).toHaveLength(0);
	});

	it('calls a cut mid-word only where the sound goes on across it', () => {
		// The word is written from 1 s to 3 s and heard from 1 s to 2 s.
		const heard = new Float32Array(1000).fill(0.0006).fill(0.1, 100, 200).fill(0.1, 500, 900);
		const levels = soundLevels(heard, 0.01);
		const until = (seconds: number) =>
			checkTimeline({
				items: [
					{
						id: 'clip',
						type: 'video',
						trackId: 'v1',
						mediaId: 'm-a',
						label: 'Talk',
						from: 0,
						durationInFrames: seconds * 30,
						sourceStart: 0,
						sourceEnd: seconds * 30,
						sourceDuration: 300,
						sourceFps: 30
					}
				],
				tracks,
				fps: 30,
				canvasWidth: 1920,
				canvasHeight: 1080,
				mediaEntries: new Map([['m-a', makeEntry(makeMedia('m-a'))]]),
				transcriptWordsByMedia: new Map([
					['m-a', [{ text: 'palavra', startSeconds: 1, endSeconds: 3 }]]
				]),
				isQuietAt: (_mediaId, seconds) => isQuietAt(levels, seconds),
				checks: ['mid_word_cut']
			}).count;
		expect(until(1.5)).toBe(1);
		expect(until(2.5)).toBe(0);
	});

	it('needs no measurement to compare pieces of one recording', () => {
		const piece = (id: string, from: number, volume: number): TimelineItem => ({
			id,
			type: 'video',
			trackId: 'v1',
			mediaId: 'm-talk',
			label: 'Talk',
			from,
			durationInFrames: 90,
			sourceStart: from * 2,
			sourceEnd: from * 2 + 90,
			sourceDuration: 3000,
			sourceFps: 30,
			volume
		});
		const report = checkTimeline({
			items: [piece('a', 0, 1), piece('b', 90, 1), piece('c', 180, 0.1)],
			tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries: new Map([['m-talk', makeEntry(makeMedia('m-talk'))]]),
			sourceLoudnessByMedia: new Map(),
			checks: ['volume_jumps']
		});
		expect(report.skipped).toEqual([]);
		expect(report.findings.map((finding) => finding.item_ids)).toEqual([['b', 'c']]);
	});

	it('invalidates cached black-edge measurements after trim, slip, media replace, or project clear', () => {
		const media = makeMedia('m-edge', { contentHash: 'hash-v1' });
		const mediaEntries = new Map<string, MediaPoolEntry>([['m-edge', makeEntry(media)]]);
		const originalClip: TimelineItem = {
			id: 'clip-1',
			type: 'video',
			trackId: 'v1',
			mediaId: 'm-edge',
			label: 'Shot',
			from: 0,
			durationInFrames: 90,
			sourceStart: 0,
			sourceEnd: 90,
			sourceDuration: 300,
			sourceFps: 30
		};

		const key = clipBlackEdgeCacheKey(originalClip, media, 30)!;
		setStoredTimelineCheckMeasurements({
			sourceSilencesByFingerprint: new Map([[mediaMeasurementFingerprint(media), []]]),
			sourceLoudnessByFingerprint: new Map([[mediaMeasurementFingerprint(media), -14]]),
			clipBlackEdgesByKey: new Map([[key, { start: true, end: false }]])
		});

		// Exact match resolves cleanly.
		const matched = resolveLoadedTimelineCheckMeasurements([originalClip], mediaEntries, 30);
		expect(matched.clipBlackEdgesByItem.get('clip-1')).toEqual({ start: true, end: false });

		// After trimming the start forward (removing the black frame), old result must NOT apply.
		const trimmedClip: TimelineItem = {
			...originalClip,
			sourceStart: 30,
			durationInFrames: 60
		};
		const afterTrim = resolveLoadedTimelineCheckMeasurements([trimmedClip], mediaEntries, 30);
		expect(afterTrim.clipBlackEdgesByItem.has('clip-1')).toBe(false);

		// After replacing the underlying file (new content hash), neither audio nor black-edge cache applies.
		const replacedMedia = makeMedia('m-edge', { contentHash: 'hash-v2' });
		const replacedEntries = new Map<string, MediaPoolEntry>([['m-edge', makeEntry(replacedMedia)]]);
		const afterReplace = resolveLoadedTimelineCheckMeasurements(
			[originalClip],
			replacedEntries,
			30
		);
		expect(afterReplace.clipBlackEdgesByItem.has('clip-1')).toBe(false);
		expect(afterReplace.sourceLoudnessByMedia.has('m-edge')).toBe(false);

		// After project change clears state, nothing resolves.
		clearLoadedTimelineCheckMeasurements();
		const afterProjectChange = resolveLoadedTimelineCheckMeasurements(
			[originalClip],
			mediaEntries,
			30
		);
		expect(afterProjectChange.clipBlackEdgesByItem.size).toBe(0);
	});
});
