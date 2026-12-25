import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { MediaPoolEntry } from '../media/pool.svelte';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { checkTimeline } from './check-timeline';

function mediaEntry(id: string): MediaPoolEntry {
	const media: MediaMetadata = {
		id,
		storageType: 'handle',
		fileName: `${id}.mp4`,
		fileSize: 1024,
		mimeType: 'video/mp4',
		duration: 12,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: []
	};
	return { media, status: 'ready', progress: 1 };
}

const track: TimelineTrack = {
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
};

describe('timeline.check with cached measurements and black-edge frames', () => {
	it('reports dead air from sourceSilencesByMedia, volume jumps from sourceLoudnessByMedia, and clip black edges', () => {
		const clip1: TimelineItem = {
			id: 'c1',
			type: 'video',
			trackId: 'v1',
			mediaId: 'm1',
			label: 'Quiet intro',
			from: 0,
			durationInFrames: 180,
			sourceStart: 0,
			sourceEnd: 180,
			sourceDuration: 360,
			sourceFps: 30,
			volume: 1,
			sourceWidth: 1920,
			sourceHeight: 1080
		};
		const clip2: TimelineItem = {
			id: 'c2',
			type: 'video',
			trackId: 'v1',
			mediaId: 'm2',
			label: 'Loud demo',
			from: 180,
			durationInFrames: 180,
			sourceStart: 0,
			sourceEnd: 180,
			sourceDuration: 360,
			sourceFps: 30,
			volume: 1,
			sourceWidth: 1920,
			sourceHeight: 1080
		};

		const report = checkTimeline({
			items: [clip1, clip2],
			tracks: [track],
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries: new Map([
				['m1', mediaEntry('m1')],
				['m2', mediaEntry('m2')]
			]),
			sourceSilencesByMedia: new Map([
				['m1', [{ start: 1, end: 4.5 }]],
				['m2', []]
			]),
			sourceLoudnessByMedia: new Map([
				['m1', -26],
				['m2', -14]
			]),
			clipBlackEdgesByItem: new Map([
				['c1', { start: true, end: false }],
				['c2', { start: false, end: true }]
			]),
			checks: ['silent_stretches', 'volume_jumps', 'black_frames']
		});

		expect(report.skipped).toEqual([]);
		expect(report.findings.some((f) => f.check === 'silent_stretches')).toBe(true);
		const volJump = report.findings.find((f) => f.check === 'volume_jumps');
		expect(volJump).toBeDefined();
		expect(volJump!.details).toMatchObject({ kind: 'volume_jumps', deltaDb: '+12.0' });
		expect(
			report.findings.some(
				(f) => f.check === 'black_frames' && f.details.kind === 'black_frames_clip_start'
			)
		).toBe(true);
		expect(
			report.findings.some(
				(f) => f.check === 'black_frames' && f.details.kind === 'black_frames_clip_end'
			)
		).toBe(true);
	});

	it('reports unmeasured files honestly in skipped instead of pretending they are clean', () => {
		const clip1: TimelineItem = {
			id: 'c1',
			type: 'video',
			trackId: 'v1',
			mediaId: 'm-unmeasured-1',
			label: 'Raw 1',
			from: 0,
			durationInFrames: 120,
			sourceStart: 0,
			sourceEnd: 120,
			sourceDuration: 300,
			sourceFps: 30,
			volume: 1
		};
		const clip2: TimelineItem = {
			id: 'c2',
			type: 'video',
			trackId: 'v1',
			mediaId: 'm-unmeasured-2',
			label: 'Raw 2',
			from: 120,
			durationInFrames: 120,
			sourceStart: 0,
			sourceEnd: 120,
			sourceDuration: 300,
			sourceFps: 30,
			volume: 1
		};

		const report = checkTimeline({
			items: [clip1, clip2],
			tracks: [track],
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries: new Map([
				['m-unmeasured-1', mediaEntry('m-unmeasured-1')],
				['m-unmeasured-2', mediaEntry('m-unmeasured-2')]
			]),
			sourceSilencesByMedia: new Map(),
			sourceLoudnessByMedia: new Map(),
			clipBlackEdgesByItem: new Map(),
			checks: ['silent_stretches', 'volume_jumps', 'black_frames']
		});

		expect(report.skipped.map((s) => s.check)).toEqual([
			'silent_stretches',
			'volume_jumps',
			'black_frames'
		]);
		expect(report.skipped.every((s) => s.reason.includes('not'))).toBe(true);
	});
});
