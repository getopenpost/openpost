/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Agent results are JSON records validated against the MCP contract. */
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { afterEach, describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '#lib/video-editor/local-ai/audio.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
import { checkSequenceMix } from '#lib/video-editor/audio/mix-check.ts';
import { findGoodMoments } from '#lib/video-editor/media/good-moments.ts';
import { analyzeAudioForAgent } from './audio-analysis-jobs';
import { renderSourceAudioPreview, renderTimelineAudioPreview } from './audio-preview';
import { mediaOverviewForAgent } from './media-overview';
import { clearAgentAnalysisCache } from './analysis-jobs';

async function syntheticVideo(seconds: number, fill: string, bright = true): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'in-memory' }) });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 250_000, keyFrameInterval: 2 });
	output.addVideoTrack(source, { frameRate: 2 });
	await output.start();
	const canvas = new OffscreenCanvas(160, 90);
	const ctx = canvas.getContext('2d')!;
	for (let step = 0; step < seconds * 2; step++) {
		ctx.fillStyle = fill;
		ctx.fillRect(0, 0, 160, 90);
		if (bright) {
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(20 + (step % 4) * 18, 20, 30, 40);
		}
		const sample = new VideoSample(canvas, { timestamp: step * 0.5, duration: 0.5 });
		await source.add(sample);
		sample.close();
	}
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

function makeMedia(
	id: string,
	blob: Blob,
	duration: number,
	mimeType: string,
	extra: Partial<MediaMetadata> = {}
): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		// SAFETY: tests supply an in-memory File handle for resolveMediaBlob.
		fileHandle: {
			getFile: async () => new File([blob], id, { type: mimeType })
		} as FileSystemFileHandle,
		fileName: extra.fileName ?? id,
		fileSize: blob.size,
		mimeType,
		duration,
		width: mimeType.startsWith('video/') ? 160 : 0,
		height: mimeType.startsWith('video/') ? 90 : 0,
		fps: mimeType.startsWith('video/') ? 2 : 0,
		codec: mimeType.startsWith('video/') ? 'avc' : 'pcm',
		audioCodec: mimeType.startsWith('audio/') ? 'pcm' : undefined,
		hasAudio: mimeType.startsWith('audio/'),
		bitrate: 0,
		tags: mimeType.startsWith('audio/') ? ['audio'] : [],
		...extra
	};
}

function toneWithSilence(durationSeconds: number, rate = 16_000): Float32Array {
	const samples = new Float32Array(durationSeconds * rate);
	for (let i = 0; i < samples.length; i++) {
		const t = i / rate;
		// Silence between 2s and 4s.
		if (t >= 2 && t < 4) continue;
		samples[i] = 0.2 * Math.sin((2 * Math.PI * 997 * i) / rate);
	}
	return samples;
}

const createdIds: string[] = [];

afterEach(async () => {
	mediaPool.clear();
	for (const id of createdIds.splice(0)) {
		await clearAgentAnalysisCache(id);
	}
});

describe('agent-ears browser workflows', () => {
	it('streams up to 60s of source audio with auto-paging, facts and cached audio_analyze events', async () => {
		const rate = 16_000;
		const samples = toneWithSilence(65, rate);
		const media = makeMedia(
			'ears-long-src',
			createFloat32WavBlob([samples], rate),
			65,
			'audio/wav',
			{ fileName: 'long.wav' }
		);
		createdIds.push(media.id);
		mediaPool.loadAll([media]);

		// First run audio_analyze so events are cached in OPFS.
		const analyzed = await analyzeAudioForAgent(media, {});
		expect(analyzed.status).toBe('completed');
		expect(Array.isArray(analyzed.measured)).toBe(true);

		// Request all 65 s -> delivers first 60 s compact mono WAV and returns `next` for the remaining 5 s.
		const page1 = await renderSourceAudioPreview(
			media,
			{ start_seconds: 0, end_seconds: 65 },
			'rev1',
			{}
		);
		expect(page1.truncated).toBe(true);
		expect(page1.end_seconds).toBe(60);
		expect(page1.mime_type).toBe('audio/wav');
		expect(Number(page1.byte_count)).toBeLessThanOrEqual(980_000);
		expect(page1.channels).toBe(1);
		expect(Array.isArray(page1.loudness_per_second_lufs)).toBe(true);
		expect((page1.loudness_per_second_lufs as number[]).length).toBe(60);
		expect((page1.silences as Array<[number, number]>).length).toBeGreaterThanOrEqual(1);
		expect((page1.audio_events as Record<string, unknown>).status).toBe('available');
		expect(page1.next).toEqual({ media_id: media.id, start_seconds: 60, end_seconds: 65 });

		// Request AAC format for the second page.
		const page2 = await renderSourceAudioPreview(
			media,
			{ start_seconds: 60, end_seconds: 65, format: 'aac' },
			'rev1',
			{}
		);
		expect(page2.truncated).toBe(false);
		expect(page2.mime_type).toBe('audio/aac');
		expect(Number(page2.byte_count)).toBeLessThan(60_000);
	});

	it('measures sequence mix, detects speech vs music balance and returns fix commands', async () => {
		const rate = 48_000;
		const len = rate * 4;
		const speechSamples = new Float32Array(len);
		const musicSamples = new Float32Array(len);
		for (let i = 0; i < len; i++) {
			// Quiet speech (-26 LUFS) and loud music (-14 LUFS) -> music too loud!
			speechSamples[i] = 0.05 * Math.sin((2 * Math.PI * 500 * i) / rate);
			musicSamples[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / rate);
		}
		const speechMedia = makeMedia(
			'ears-speech',
			createFloat32WavBlob([speechSamples, speechSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'host_voice.wav' }
		);
		const musicMedia = makeMedia(
			'ears-music',
			createFloat32WavBlob([musicSamples, musicSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'bgm_music.wav' }
		);
		createdIds.push(speechMedia.id, musicMedia.id);
		mediaPool.loadAll([speechMedia, musicMedia]);

		const project = createBlankProject('MixCheck', { width: 1280, height: 720, fps: 30 });
		project.timeline!.tracks = [
			{
				id: 'a-voice',
				name: 'Voice',
				kind: 'audio',
				height: 60,
				order: 0,
				visible: true,
				locked: false,
				muted: false,
				solo: false,
				volume: 1
			},
			{
				id: 'a-music',
				name: 'Music',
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
		project.timeline!.items = [
			{
				id: 'item-voice',
				type: 'audio',
				trackId: 'a-voice',
				mediaId: speechMedia.id,
				label: 'Voice',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			},
			{
				id: 'item-music',
				type: 'audio',
				trackId: 'a-music',
				mediaId: musicMedia.id,
				label: 'Music',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			}
		];

		const report = await checkSequenceMix(project, { target: 'broadcast' });
		expect(report.target).toBe('broadcast');
		expect(report.target_lufs).toBe(-23);
		expect(report.integrated_lufs).not.toBeNull();
		expect(report.speech_vs_music.status).toBe('music_too_loud');
		expect(report.commands.some((cmd) => cmd.kind === 'audio.ducking')).toBe(true);
		expect(report.commands.some((cmd) => cmd.kind === 'audio.masterVolume')).toBe(true);

		// Also verify timeline preview_audio returns facts on the same project.
		const tlPreview = await renderTimelineAudioPreview(
			project,
			120,
			'root',
			{ start_frame: 0, end_frame: 120, include_audio: false },
			'rev2',
			{}
		);
		expect(tlPreview.audio_omitted).toBe(true);
		expect(tlPreview.integrated_lufs).toBeCloseTo(report.integrated_lufs!, 0);
	});

	it('overviews multiple files with a contact sheet and ranks good moments', async () => {
		const brightVid = makeMedia(
			'ears-bright',
			await syntheticVideo(4, '#3060a0', true),
			4,
			'video/mp4',
			{
				fileName: 'bright.mp4',
				relativePath: 'trip/bright.mp4',
				recordedAt: '2026-10-01T10:00:00Z'
			}
		);
		const darkVid = makeMedia(
			'ears-dark',
			await syntheticVideo(4, '#020202', false),
			4,
			'video/mp4',
			{ fileName: 'dark.mp4', relativePath: 'trip/dark.mp4', recordedAt: '2026-10-01T10:05:00Z' }
		);
		createdIds.push(brightVid.id, darkVid.id);
		mediaPool.loadAll([brightVid, darkVid]);

		const overview = await mediaOverviewForAgent(
			{ folder: 'trip', contact_sheet: true, frames_per_file: 1 },
			{}
		);
		expect(overview.status).toBe('completed');
		expect(overview.file_count).toBe(2);
		expect((overview.lines as string[]).length).toBe(2);
		expect(overview.mime_type).toBe('image/jpeg');
		expect(typeof overview.image_base64).toBe('string');

		const files = overview.files as Array<{ media_id: string; dark: boolean | null }>;
		expect(files.find((f) => f.media_id === brightVid.id)?.dark).toBe(false);
		expect(files.find((f) => f.media_id === darkVid.id)?.dark).toBe(true);

		const ranked = await findGoodMoments([brightVid, darkVid], { limit: 5 });
		expect(ranked.moments.length).toBeGreaterThanOrEqual(2);
		expect(ranked.moments[0]!.media_id).toBe(brightVid.id);
		expect(ranked.unmeasured.some((u) => u.includes('faces'))).toBe(true);
	});
});
