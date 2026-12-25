import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { annexBNals, nalType } from './avc/bits';
import { buildAvcC, parseSps, writeSps } from './avc/parameter-sets';
import type { ProbedSourceInfo } from './instant-sources';
import { diagnoseSplices } from './splice-reasons';

const TRACK: TimelineTrack = {
	id: 'v1',
	name: 'V1',
	kind: 'video',
	height: 64,
	locked: false,
	visible: true,
	muted: false,
	solo: false,
	order: 0
};

function loadDescription(fixture: 'reconstruct-main' | 'cavlc'): Uint8Array {
	const url = new URL(`./fixtures/avc-${fixture}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	return buildAvcC(
		nals.find((nal) => nalType(nal) === 7)!,
		[nals.find((nal) => nalType(nal) === 8)!]
	);
}

function makeMedia(overrides: Partial<MediaMetadata> = {}): MediaMetadata {
	return {
		id: 'm1',
		storageType: 'workspace',
		fileName: 'clip.mp4',
		fileSize: 12_000_000,
		mimeType: 'video/mp4',
		duration: 10,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 9_600_000,
		audioCodec: 'aac',
		hasAudio: true,
		tags: [],
		...overrides
	};
}

function makeProbed(
	description: Uint8Array,
	overrides: Partial<NonNullable<ProbedSourceInfo['video']>> = {}
): ProbedSourceInfo {
	const times = Array.from({ length: 300 }, (_, i) => i / 30);
	const keyframes = [0, 2, 4, 6, 8];
	return {
		mediaId: 'm1',
		duration: 10,
		audio: null,
		video: {
			trackIndex: 0,
			codec: 'avc',
			codedWidth: 1920,
			codedHeight: 1080,
			rotation: 0,
			fps: 30,
			colorKey: '',
			configKey: 'avc',
			keyframes,
			closedCuts: null,
			duration: 10,
			packetTimes: times,
			byteLength: 12_000_000,
			description,
			...overrides
		}
	};
}

function makeProject(items: TimelineItem[], width = 1920, height = 1080): Project {
	return {
		id: 'p1',
		name: 'Test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 10,
		metadata: { width, height, fps: 30 },
		timeline: { tracks: [TRACK], items, transitions: [] }
	};
}

function baseClip(overrides: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id: 'c1',
		trackId: TRACK.id,
		from: 0,
		durationInFrames: 180,
		label: 'Clip 1',
		type: 'video',
		mediaId: 'm1',
		sourceStart: 0,
		sourceEnd: 180,
		sourceFps: 30,
		...overrides
	};
}

describe('diagnoseSplices', () => {
	const cabacDesc = loadDescription('reconstruct-main');
	const cavlcDesc = loadDescription('cavlc');

	it('reports draft quality with a one-click fix to standard quality', () => {
		const result = diagnoseSplices({
			project: makeProject([baseClip()]),
			media: [makeMedia()],
			sources: new Map([['m1', makeProbed(cabacDesc)]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'draft',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals[0]).toMatchObject({
			code: 'draft-quality',
			fix: { kind: 'use-standard-quality' }
		});
	});

	it('reports a 4K high-bitrate source on standard quality with a one-click fix to high quality', () => {
		// 42.5 Mbps 4K30 clip exceeds the 30 Mbps standard ceiling but fits the 80 Mbps high ceiling.
		const byteLength = Math.round((42_500_000 * 10) / 8);
		const result = diagnoseSplices({
			project: makeProject([baseClip()], 3840, 2160),
			media: [makeMedia({ width: 3840, height: 2160, bitrate: 42_500_000 })],
			sources: new Map([
				[
					'm1',
					makeProbed(cabacDesc, {
						codedWidth: 3840,
						codedHeight: 2160,
						byteLength
					})
				]
			]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'standard',
				width: 3840,
				height: 2160,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals).toContainEqual(
			expect.objectContaining({
				code: 'source-bitrate',
				fix: { kind: 'use-high-quality' }
			})
		);
	});

	it('reports HEVC sources with code source-codec and detail hevc', () => {
		const result = diagnoseSplices({
			project: makeProject([baseClip()]),
			media: [makeMedia({ codec: 'hevc' })],
			sources: new Map([['m1', makeProbed(cabacDesc, { codec: 'hevc' })]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals).toContainEqual(
			expect.objectContaining({ code: 'source-codec', detail: 'hevc' })
		);
	});

	it('reports HDR (PQ) sources as source-hdr', () => {
		const url = new URL('./fixtures/avc-reconstruct-main.264', import.meta.url);
		const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
		const sps = parseSps(nals.find((nal) => nalType(nal) === 7)!);
		const hdrSps = writeSps({
			...sps,
			colour: { fullRange: false, primaries: 9, transfer: 16, matrix: 9 }
		});
		const hdrDesc = buildAvcC(hdrSps, [nals.find((nal) => nalType(nal) === 8)!]);
		const result = diagnoseSplices({
			project: makeProject([baseClip()]),
			media: [makeMedia()],
			sources: new Map([['m1', makeProbed(hdrDesc)]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals).toContainEqual(
			expect.objectContaining({ code: 'source-hdr', detail: 'pq' })
		);
	});

	it('reports CAVLC sources when a cover needs macroblock edits', () => {
		const cover: TimelineItem = {
			id: 't1',
			trackId: TRACK.id,
			from: 0,
			durationInFrames: 180,
			label: 'Title',
			type: 'text',
			text: 'Hello',
			transform: { x: 0, y: 0, width: 300, height: 80, rotation: 0, opacity: 1 }
		};
		const result = diagnoseSplices({
			project: makeProject([baseClip(), cover]),
			media: [makeMedia()],
			sources: new Map([['m1', makeProbed(cavlcDesc)]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals).toContainEqual(expect.objectContaining({ code: 'source-cavlc' }));
	});

	it('reports unknown item fields (like hide or steady) safely as clip-unknown-field', () => {
		// SAFETY: tests intentionally construct an item carrying an unknown future field to verify clip-unknown-field reporting.
		const steadied = { ...baseClip(), steady: { mode: 'smooth' } } as TimelineItem;
		const result = diagnoseSplices({
			project: makeProject([steadied]),
			media: [makeMedia()],
			sources: new Map([['m1', makeProbed(cabacDesc)]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(0);
		expect(result.refusals).toContainEqual(
			expect.objectContaining({
				code: 'clip-unknown-field',
				itemIds: ['c1'],
				fix: { kind: 'show-on-timeline', itemIds: ['c1'] }
			})
		);
	});

	it('reports 100% kept share with zero refusals for a mid-GOP H.264 clip with a small cover', () => {
		const cover: TimelineItem = {
			id: 't1',
			trackId: TRACK.id,
			from: 0,
			durationInFrames: 180,
			label: 'Title',
			type: 'text',
			text: 'Hello',
			transform: { x: 0, y: 0, width: 300, height: 80, rotation: 0, opacity: 1 }
		};
		const result = diagnoseSplices({
			project: makeProject([baseClip({ sourceStart: 30, sourceEnd: 210 }), cover]),
			media: [makeMedia()],
			sources: new Map([['m1', makeProbed(cabacDesc)]]),
			settings: {
				format: 'mp4',
				codec: 'avc',
				quality: 'high',
				width: 1920,
				height: 1080,
				burnSubtitles: false,
				startFrame: 0,
				totalFrames: 180
			}
		});
		expect(result.keptShare).toBe(1);
		expect(result.refusals).toEqual([]);
	});
});
