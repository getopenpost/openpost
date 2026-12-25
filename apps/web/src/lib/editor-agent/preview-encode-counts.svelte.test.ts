import { afterEach, describe, expect, it, vi } from 'vitest';
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createBlankProject, createDefaultTracks } from '#lib/video-editor/project/defaults.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { handleVideoAgentRequest } from './video-executor.svelte';

async function sampleVideo(): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({
		target,
		format: new Mp4OutputFormat({ fastStart: 'in-memory' })
	});
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 400_000,
		keyFrameInterval: 1
	});
	output.addVideoTrack(source, { frameRate: 2 });
	await output.start();
	const canvas = new OffscreenCanvas(1280, 720);
	const ctx = canvas.getContext('2d')!;
	for (let i = 0; i < 4; i++) {
		ctx.fillStyle = i % 2 === 0 ? '#cc3333' : '#3366cc';
		ctx.fillRect(0, 0, 1280, 720);
		const sample = new VideoSample(canvas, { timestamp: i / 2, duration: 0.5 });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

describe('media_frame and preview_render direct JPEG encoding', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		editorSession.project = null;
		mediaPool.clear();
		sequenceStore.reset();
		timelineStore.__resetForTesting();
		transitionsStore.setAll([]);
	});

	it('encodes media_frame and preview_render directly to JPEG with zero PNG encodes or ImageBitmap decodes', async () => {
		const blob = await sampleVideo();
		const media: MediaMetadata = {
			id: 'direct-jpeg-src',
			storageType: 'handle',
			// SAFETY: video resolution only calls getFile on a linked handle.
			fileHandle: {
				kind: 'file',
				name: 'sample.mp4',
				getFile: async () => new File([blob], 'sample.mp4', { type: 'video/mp4' })
			} as FileSystemFileHandle,
			fileName: 'sample.mp4',
			fileSize: blob.size,
			mimeType: 'video/mp4',
			duration: 2,
			width: 1280,
			height: 720,
			fps: 2,
			codec: 'avc',
			bitrate: 400_000,
			tags: ['video']
		};
		mediaPool.upsert(media, 'ready');

		const project = createBlankProject('PreviewDirect');
		editorSession.project = project;
		editorSession.loading = false;
		const tracks = createDefaultTracks();
		const v1 = tracks.find((t) => t.kind === 'video')!;
		sequenceStore.load(
			{
				tracks,
				items: [
					{
						id: 'clip-1',
						type: 'video',
						trackId: v1.id,
						mediaId: media.id,
						from: 0,
						durationInFrames: 60,
						sourceStart: 0,
						sourceEnd: 4,
						sourceFps: 2,
						sourceWidth: 1280,
						sourceHeight: 720,
						label: 'sample'
					}
				]
			},
			project.metadata
		);

		const convertSpy = vi.spyOn(OffscreenCanvas.prototype, 'convertToBlob');
		const bitmapSpy = vi.spyOn(globalThis, 'createImageBitmap');

		const frameResult = await handleVideoAgentRequest({
			id: 'req-frame',
			operation: 'media_frame',
			arguments: { media_id: media.id, time_seconds: 0.5 },
			status: 'leased'
		});
		expect(frameResult.mime_type).toBe('image/jpeg');
		expect(frameResult.width_px).toBe(640);
		expect(frameResult.height_px).toBe(360);
		expect(
			convertSpy.mock.calls.filter(([opts]) => (opts?.type ?? 'image/png') === 'image/png')
		).toHaveLength(0);
		expect(bitmapSpy).toHaveBeenCalledTimes(0);

		convertSpy.mockClear();
		bitmapSpy.mockClear();

		const previewResult = await handleVideoAgentRequest({
			id: 'req-preview',
			operation: 'preview_render',
			arguments: { project_id: project.id, frame: 10 },
			status: 'leased'
		});
		expect(previewResult.mime_type).toBe('image/jpeg');
		expect(previewResult.width_px).toBe(640);
		expect(
			convertSpy.mock.calls.filter(([opts]) => (opts?.type ?? 'image/png') === 'image/png')
		).toHaveLength(0);
		expect(bitmapSpy).toHaveBeenCalledTimes(0);
	}, 30_000);
});
