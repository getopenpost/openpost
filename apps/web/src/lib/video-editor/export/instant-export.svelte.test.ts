import { afterEach, describe, expect, it } from 'vitest';
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink, canEncodeAudio } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import h264AUrl from './fixtures/h264-bframes-a.mp4?url';
import h264BUrl from './fixtures/h264-bframes-b.mp4?url';
import { mediaPool } from '../media/pool.svelte';
import { renderMultiTrackVideoArtifact } from '../media/render-export';
import type { Project, TimelineItem } from '../project/types';
import { planExport } from './export-plan';

const FPS = 30;
// Chromium builds without proprietary codecs (CI) cannot encode AAC; export preflight
// blocks those exports, so only browsers with an AAC encoder exercise the mix path.
const encodesAac = await canEncodeAudio('aac').catch(() => false);

async function cloudMedia(id: string, url: string): Promise<MediaMetadata> {
	const blob = await (await fetch(url)).blob();
	const media: MediaMetadata = {
		id,
		storageType: 'cloud',
		remoteUrl: URL.createObjectURL(blob),
		fileName: `${id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration: 4,
		width: 320,
		height: 180,
		fps: FPS,
		codec: 'avc',
		bitrate: 200_000,
		audioCodec: 'aac',
		hasAudio: true,
		tags: []
	};
	mediaPool.upsert(media, 'ready');
	return media;
}

function clip(id: string, from: number, sourceStart: number, frames: number, mediaId = 'a') {
	const base = {
		from,
		durationInFrames: frames,
		mediaId,
		sourceStart,
		sourceEnd: sourceStart + frames,
		sourceFps: FPS,
		linkedGroupId: id
	};
	return [
		{ id, trackId: 'v', label: id, type: 'video', ...base },
		{ id: `${id}-a`, trackId: 'a', label: id, type: 'audio', ...base }
	] satisfies TimelineItem[];
}

function project(items: TimelineItem[]): Project {
	const track = {
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false
	};
	return {
		id: 'instant',
		name: 'Instant',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 320, height: 180, fps: FPS },
		timeline: {
			tracks: [
				{ ...track, id: 'v', name: 'V1', kind: 'video', order: 0 },
				{ ...track, id: 'a', name: 'A1', kind: 'audio', order: 1 },
				{ ...track, id: 'music', name: 'A2', kind: 'audio', order: 2 }
			],
			items,
			transitions: []
		}
	};
}

async function frameCount(blob: Blob): Promise<{ frames: number; audioCodec: string | null }> {
	const input = new Input({
		formats: ALL_FORMATS,
		source: new BlobSource(blob)
	});
	try {
		let frames = 0;
		for await (const sample of new VideoSampleSink(
			(await input.getPrimaryVideoTrack())!
		).samples()) {
			frames++;
			sample.close();
		}
		return {
			frames,
			audioCodec: (await (await input.getPrimaryAudioTrack())?.getCodec()) ?? null
		};
	} finally {
		input.dispose();
	}
}

afterEach(() => mediaPool.clear());

describe('instant export through the renderer', () => {
	it('executes the preflight plan: copied joins of two sources decode frame for frame', async () => {
		const media = [await cloudMedia('a', h264AUrl), await cloudMedia('b', h264BUrl)];
		// Keyframes every 30 frames; out-points on keyframes are decode-order cuts.
		const timeline = project([
			...clip('c1', 0, 0, 30),
			...clip('c2', 30, 60, 30, 'b'),
			...clip('c3', 60, 90, 30)
		]);
		const settings = { format: 'mp4', subtitleMode: 'none' } as const;
		const plan = await planExport(timeline, settings, media);
		expect(plan.blockers).toEqual([]);
		expect(plan.kind).toBe('instant');
		const artifact = await renderMultiTrackVideoArtifact(timeline, {
			...settings,
			plan
		});
		expect(artifact).toMatchObject({
			renderPath: 'instant',
			reencodedSeconds: 0
		});
		expect(artifact.fallbackReason).toBeUndefined();
		expect(await frameCount(artifact.blob)).toEqual({
			frames: 90,
			audioCodec: 'aac'
		});
	});

	it.skipIf(!encodesAac)(
		'copies video and encodes only the mix when a music bed plays',
		async () => {
			const media = [await cloudMedia('a', h264AUrl), await cloudMedia('b', h264BUrl)];
			const timeline = project([
				...clip('c1', 0, 30, 30),
				{
					id: 'bed',
					trackId: 'music',
					label: 'Bed',
					type: 'audio',
					mediaId: 'b',
					from: 0,
					durationInFrames: 30,
					sourceFps: FPS,
					volume: 0.3
				}
			]);
			const plan = await planExport(timeline, { format: 'mp4', subtitleMode: 'none' }, media);
			expect(plan.kind).toBe('instant-video');
			expect(plan.audioPlan.reasons.map((reason) => reason.code)).toEqual(['other-audio']);
			const artifact = await renderMultiTrackVideoArtifact(timeline, {
				format: 'mp4',
				plan
			});
			expect(artifact.renderPath).toBe('instant-video');
			expect(await frameCount(artifact.blob)).toEqual({
				frames: 30,
				audioCodec: 'aac'
			});
		}
	);

	it.skipIf(!encodesAac)('renders when a cut starts between keyframes and says why', async () => {
		const media = [await cloudMedia('a', h264AUrl)];
		const timeline = project(clip('c1', 0, 15, 15));
		const plan = await planExport(timeline, { format: 'mp4', subtitleMode: 'none' }, media);
		expect(plan.kind).toBe('render');
		expect(plan.blockers[0]).toMatchObject({
			code: 'keyframe',
			itemIds: ['c1']
		});
		const artifact = await renderMultiTrackVideoArtifact(timeline, {
			format: 'mp4',
			plan
		});
		expect(artifact.renderPath).toBe('render');
		expect(artifact.reencodedSeconds).toBeCloseTo(0.5);
		expect((await frameCount(artifact.blob)).frames).toBe(15);
	});
});
