/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-runtime-typeof -- Agent results are untrusted JSON records validated against the MCP contract in browser tests. */
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { afterEach, describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '#lib/video-editor/local-ai/audio.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
import { checkSequenceMix, type MixFixCommand } from '#lib/video-editor/audio/mix-check.ts';
import { mixerDbToGain } from '#lib/video-editor/audio/mixer-utils.ts';
import {
	ENHANCE_VOICE_DEFAULT_STRENGTH,
	enhanceVoicePatch
} from '#lib/video-editor/audio/voice-enhance.ts';
import { findGoodMoments } from '#lib/video-editor/media/good-moments.ts';
import { loadTimelineCheckMeasurements } from '#lib/video-editor/timeline/check-measurements.ts';
import { checkTimeline } from '#lib/video-editor/timeline/check-timeline.ts';
import type { Project } from '#lib/video-editor/project/types.ts';
import { saveSourceTranscript } from '#lib/video-editor/workspace-fs/source-transcripts.ts';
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
		if (t >= 2 && t < 4) continue;
		samples[i] = 0.2 * Math.sin((2 * Math.PI * 997 * i) / rate);
	}
	return samples;
}

/** Apply returned MixFixCommands onto a Project document so a second `checkSequenceMix` can verify convergence. */
function applyMixCommandsToProject(project: Project, commands: readonly MixFixCommand[]): Project {
	const timeline = project.timeline!;
	let masterVolumeDb = timeline.masterVolumeDb ?? 0;
	let tracks = timeline.tracks.map((t) => ({ ...t }));
	let items = timeline.items.map((item) => ({ ...item }));

	for (const cmd of commands) {
		if (cmd.kind === 'audio.ducking') {
			const ids = new Set(cmd.args.itemIds);
			items = items.map((item) =>
				ids.has(item.id)
					? {
							...item,
							audioDucking: cmd.args.enabled
								? {
										duckOthersDb: cmd.args.amountDb,
										attackSec: 0.08,
										releaseSec: 0.25,
										targetTrackIds: cmd.args.targetTrackIds
									}
								: undefined
						}
					: item
			);
		} else if (cmd.kind === 'audio.trackVolume') {
			const gain = mixerDbToGain(cmd.args.volumeDb);
			tracks = tracks.map((t) => (t.id === cmd.args.trackId ? { ...t, volume: gain } : t));
		} else if (cmd.kind === 'audio.enhanceVoice' && cmd.args.enabled) {
			const ids = new Set(cmd.args.itemIds);
			items = items.map((item) =>
				ids.has(item.id)
					? { ...item, ...enhanceVoicePatch(item, ENHANCE_VOICE_DEFAULT_STRENGTH) }
					: item
			);
		} else if (cmd.kind === 'audio.masterVolume') {
			masterVolumeDb = cmd.args.volumeDb;
		}
	}

	return {
		...project,
		timeline: { ...timeline, masterVolumeDb, tracks, items }
	};
}

const createdIds: string[] = [];
const testTranscriptStorage = { kind: 'local' as const, root: null };

afterEach(async () => {
	mediaPool.clear();
	for (const id of createdIds.splice(0)) {
		await clearAgentAnalysisCache(id);
	}
});

describe('agent-ears browser workflows', () => {
	it('defaults preview_audio to facts-only with note, and streams up to 60s mono WAV/AAC when include_audio is true', async () => {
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

		const analyzed = await analyzeAudioForAgent(media, {});
		expect(analyzed.status).toBe('completed');
		expect(Array.isArray(analyzed.measured)).toBe(true);

		// Default call omits audio bytes and tells text-only agents how to request audio.
		const factsOnly = await renderSourceAudioPreview(
			media,
			{ start_seconds: 0, end_seconds: 10 },
			'rev1',
			testTranscriptStorage
		);
		expect(factsOnly.audio_omitted).toBe(true);
		expect(String(factsOnly.audio_note)).toContain('include_audio true');
		expect(factsOnly.audio_base64).toBeUndefined();
		expect((factsOnly.audio_events as Record<string, unknown>).status).toBe('available');
		expect('possible_music' in (factsOnly.audio_events as Record<string, unknown>)).toBe(true);
		expect('laughter' in (factsOnly.audio_events as Record<string, unknown>)).toBe(false);

		// Opt-in include_audio: true delivers up to 60 s compact mono WAV and auto-pages.
		const page1 = await renderSourceAudioPreview(
			media,
			{ start_seconds: 0, end_seconds: 65, include_audio: true },
			'rev1',
			testTranscriptStorage
		);
		expect(page1.truncated).toBe(true);
		expect(page1.end_seconds).toBe(60);
		expect(page1.mime_type).toBe('audio/wav');
		expect(Number(page1.byte_count)).toBeLessThanOrEqual(980_000);
		expect(page1.channels).toBe(1);
		expect((page1.loudness_per_second_lufs as number[]).length).toBe(60);
		expect((page1.silences as Array<[number, number]>).length).toBeGreaterThanOrEqual(1);
		expect(page1.next).toEqual({ media_id: media.id, start_seconds: 60, end_seconds: 65 });

		// AAC format on page 2.
		const page2 = await renderSourceAudioPreview(
			media,
			{ start_seconds: 60, end_seconds: 65, format: 'aac', include_audio: true },
			'rev1',
			testTranscriptStorage
		);
		expect(page2.truncated).toBe(false);
		expect(page2.mime_type).toBe('audio/aac');
		expect(Number(page2.byte_count)).toBeLessThan(60_000);
	});

	it('converges to within_target on a second audio.checkMix for music too loud, one quiet voice clip, and clipping', async () => {
		const rate = 48_000;
		const len = rate * 4;

		// Case A: Music too loud over speech -> ONE music fix (ducking, NOT ducking+trackVolume) + post-duck masterVolume.
		const speechSamples = new Float32Array(len);
		const musicSamples = new Float32Array(len);
		for (let i = 0; i < len; i++) {
			speechSamples[i] = 0.08 * Math.sin((2 * Math.PI * 500 * i) / rate);
			musicSamples[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / rate);
		}
		const speechMedia = makeMedia(
			'ears-speech-a',
			createFloat32WavBlob([speechSamples, speechSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'host_voice.wav' }
		);
		const musicMedia = makeMedia(
			'ears-music-a',
			createFloat32WavBlob([musicSamples, musicSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'bgm_music.wav' }
		);
		createdIds.push(speechMedia.id, musicMedia.id);

		// Case B: One quiet voice clip (~-30 LUFS).
		const quietSamples = new Float32Array(len);
		for (let i = 0; i < len; i++) quietSamples[i] = 0.03 * Math.sin((2 * Math.PI * 500 * i) / rate);
		const quietMedia = makeMedia(
			'ears-quiet-voice',
			createFloat32WavBlob([quietSamples, quietSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'quiet_voice.wav' }
		);

		// Case C: Clipping track (gain > 1.0 when combined with track boost).
		const hotSamples = new Float32Array(len);
		for (let i = 0; i < len; i++) hotSamples[i] = 0.85 * Math.sin((2 * Math.PI * 997 * i) / rate);
		const hotMedia = makeMedia(
			'ears-hot-clip',
			createFloat32WavBlob([hotSamples, hotSamples], rate),
			4,
			'audio/wav',
			{ fileName: 'hot_voice.wav' }
		);
		createdIds.push(quietMedia.id, hotMedia.id);
		mediaPool.loadAll([speechMedia, musicMedia, quietMedia, hotMedia]);

		// Verify Case A (music too loud).
		const projA = createBlankProject('MixA', { width: 1280, height: 720, fps: 30 });
		projA.timeline!.tracks = [
			{
				id: 'a-v',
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
				id: 'a-m',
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
		projA.timeline!.items = [
			{
				id: 'item-v',
				type: 'audio',
				trackId: 'a-v',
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
				id: 'item-m',
				type: 'audio',
				trackId: 'a-m',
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
		const checkA1 = await checkSequenceMix(projA, {
			target: 'broadcast',
			speechItemIds: ['item-v'],
			musicItemIds: ['item-m']
		});
		expect(checkA1.speech_vs_music.status).toBe('music_too_loud');
		// Never emit BOTH ducking and trackVolume for the same music problem.
		const hasDuck = checkA1.commands.some((c) => c.kind === 'audio.ducking');
		const hasTrackVol = checkA1.commands.some((c) => c.kind === 'audio.trackVolume');
		expect(hasDuck).toBe(true);
		expect(hasTrackVol).toBe(false);
		// Enhance voice must never target music items.
		for (const cmd of checkA1.commands) {
			if (cmd.kind === 'audio.enhanceVoice') {
				expect(cmd.args.itemIds).not.toContain('item-m');
			}
		}
		const fixedA = applyMixCommandsToProject(projA, checkA1.commands);
		const checkA2 = await checkSequenceMix(fixedA, {
			target: 'broadcast',
			speechItemIds: ['item-v'],
			musicItemIds: ['item-m']
		});
		expect(checkA2.within_target).toBe(true);

		// Verify Case B (one quiet voice clip -> reaches social -14 LUFS).
		const projB = createBlankProject('MixB', { width: 1280, height: 720, fps: 30 });
		projB.timeline!.tracks = [
			{
				id: 'a-v',
				name: 'Voice',
				kind: 'audio',
				height: 60,
				order: 0,
				visible: true,
				locked: false,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		projB.timeline!.items = [
			{
				id: 'item-q',
				type: 'audio',
				trackId: 'a-v',
				mediaId: quietMedia.id,
				label: 'Voice',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			}
		];
		const checkB1 = await checkSequenceMix(projB, {
			target: 'social',
			speechItemIds: ['item-q']
		});
		expect(checkB1.within_target).toBe(false);
		const fixedB = applyMixCommandsToProject(projB, checkB1.commands);
		const checkB2 = await checkSequenceMix(fixedB, {
			target: 'social',
			speechItemIds: ['item-q']
		});
		expect(checkB2.within_target).toBe(true);

		// Verify Case C (clipping -> reaches social -14 LUFS without clipping).
		const projC = createBlankProject('MixC', { width: 1280, height: 720, fps: 30 });
		projC.timeline!.masterVolumeDb = 6; // pushes 0.85 peak well past 1.0 -> clips
		projC.timeline!.tracks = [
			{
				id: 'a-v',
				name: 'Voice',
				kind: 'audio',
				height: 60,
				order: 0,
				visible: true,
				locked: false,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		projC.timeline!.items = [
			{
				id: 'item-h',
				type: 'audio',
				trackId: 'a-v',
				mediaId: hotMedia.id,
				label: 'Voice',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			}
		];
		const checkC1 = await checkSequenceMix(projC, { target: 'social' });
		expect(checkC1.clipping.detected).toBe(true);
		const fixedC = applyMixCommandsToProject(projC, checkC1.commands);
		const checkC2 = await checkSequenceMix(fixedC, { target: 'social' });
		expect(checkC2.clipping.detected).toBe(false);
		expect(checkC2.within_target).toBe(true);

		// Verify timeline preview_audio defaults to facts-only with note.
		const tlPreview = await renderTimelineAudioPreview(
			projA,
			120,
			'root',
			{ start_frame: 0, end_frame: 120 },
			'rev2',
			testTranscriptStorage
		);
		expect(tlPreview.audio_omitted).toBe(true);
		expect(String(tlPreview.audio_note)).toContain('include_audio true');
	});

	it('overviews files returning lines by default, full on request, reporting totals/unreadable files and ranking moments', async () => {
		const brightVid = makeMedia(
			'ears-bright',
			await syntheticVideo(4, '#3060a0', true),
			4,
			'video/mp4',
			{
				fileName: 'bright.mp4',
				sourcePath: 'trip/bright.mp4',
				recordedAt: '2026-10-01T10:00:00Z'
			}
		);
		const darkVid = makeMedia(
			'ears-dark',
			await syntheticVideo(4, '#020202', false),
			4,
			'video/mp4',
			{ fileName: 'dark.mp4', sourcePath: 'trip/dark.mp4', recordedAt: '2026-10-01T10:05:00Z' }
		);
		const brokenVid: MediaMetadata = {
			...makeMedia('ears-broken', new Blob([]), 4, 'video/mp4', {
				fileName: 'broken.mp4',
				sourcePath: 'trip/broken.mp4'
			}),
			// SAFETY: test simulates an unreadable file handle.
			fileHandle: {
				getFile: async (): Promise<File> => {
					throw new Error('Disk read failed');
				}
			} as FileSystemFileHandle
		};
		createdIds.push(brightVid.id, darkVid.id, brokenVid.id);
		mediaPool.loadAll([brightVid, darkVid, brokenVid]);

		// Default detail returns lines ONLY (not files).
		const linesOverview = await mediaOverviewForAgent(
			{ folder: 'trip', contact_sheet: true, frames_per_file: 1 },
			testTranscriptStorage
		);
		expect(linesOverview.status).toBe('completed');
		expect(linesOverview.total_files).toBe(3);
		expect(linesOverview.file_count).toBe(3);
		expect(linesOverview.truncated).toBe(false);
		expect(Array.isArray(linesOverview.lines)).toBe(true);
		expect(linesOverview.files).toBeUndefined();
		expect(linesOverview.unreadable_count).toBe(1);
		expect((linesOverview.lines as string[]).some((l) => l.includes('unreadable:'))).toBe(true);
		expect(linesOverview.mime_type).toBe('image/jpeg');

		// detail: 'full' returns files ONLY (not lines).
		const fullOverview = await mediaOverviewForAgent(
			{ folder: 'trip', detail: 'full' },
			testTranscriptStorage
		);
		expect(fullOverview.lines).toBeUndefined();
		const files = fullOverview.files as Array<{
			media_id: string;
			dark: boolean | null;
			unreadable?: boolean;
		}>;
		expect(files.find((f) => f.media_id === brightVid.id)?.dark).toBe(false);
		expect(files.find((f) => f.media_id === darkVid.id)?.dark).toBe(true);
		expect(files.find((f) => f.media_id === brokenVid.id)?.unreadable).toBe(true);

		const ranked = await findGoodMoments([brightVid, darkVid], { limit: 5 });
		expect(ranked.moments.length).toBeGreaterThanOrEqual(2);
		expect(ranked.moments[0]!.media_id).toBe(brightVid.id);
		expect('faces' in ranked.moments[0]!.signals).toBe(false);
	});

	it('shows spoken words in the overview as soon as a file is transcribed', async () => {
		const voice = makeMedia(
			'ears-transcribed',
			createFloat32WavBlob([toneWithSilence(4)], 16_000),
			4,
			'audio/wav'
		);
		createdIds.push(voice.id);
		mediaPool.loadAll([voice]);
		const directory = await navigator.storage.getDirectory();
		const root = await directory.getDirectoryHandle('ears-transcripts', { create: true });
		const storage = { kind: 'local' as const, root };
		const line = async () =>
			String(((await mediaOverviewForAgent({}, storage)).lines as string[])[0]);
		try {
			expect(await line()).not.toContain('good morning');
			await saveSourceTranscript({
				media: voice,
				storage,
				selection: { model: 'whisper-base', quantization: 'q8' },
				resolvedModel: 'whisper-base',
				words: [
					{ text: 'good', startSeconds: 0, endSeconds: 0.4 },
					{ text: 'morning', startSeconds: 0.4, endSeconds: 1 }
				]
			});
			expect(await line()).toContain('speech:"good morning"');
		} finally {
			await directory.removeEntry('ears-transcripts', { recursive: true });
		}
	});

	it('feeds cached silences, loudness and cheap black start/end frames into timeline.check', async () => {
		const blackStartVideo = await syntheticVideo(3, '#000000', false);
		const blackMedia = makeMedia('ears-black-edge', blackStartVideo, 3, 'video/mp4', {
			fileName: 'black-edge.mp4'
		});
		const rate = 16_000;
		const audioWithSilence = toneWithSilence(8, rate);
		const audioMedia = makeMedia(
			'ears-silent-check',
			createFloat32WavBlob([audioWithSilence], rate),
			8,
			'audio/wav',
			{ fileName: 'with-silence.wav' }
		);
		createdIds.push(blackMedia.id, audioMedia.id);
		mediaPool.loadAll([blackMedia, audioMedia]);

		const analyzed = await analyzeAudioForAgent(audioMedia, {});
		expect(analyzed.status).toBe('completed');

		const tracks = [
			{
				id: 'v1',
				name: 'V1',
				kind: 'video' as const,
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
				kind: 'audio' as const,
				height: 60,
				order: 1,
				visible: true,
				locked: false,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		const items = [
			{
				id: 'clip-black',
				type: 'video' as const,
				trackId: 'v1',
				mediaId: blackMedia.id,
				label: 'Black clip',
				from: 0,
				durationInFrames: 90,
				sourceStart: 0,
				sourceEnd: 90,
				sourceDuration: 90,
				sourceFps: 30,
				sourceWidth: 160,
				sourceHeight: 90
			},
			{
				id: 'clip-audio',
				type: 'audio' as const,
				trackId: 'a1',
				mediaId: audioMedia.id,
				label: 'Audio clip',
				from: 0,
				durationInFrames: 240,
				sourceStart: 0,
				sourceEnd: 240,
				sourceDuration: 240,
				sourceFps: 30,
				volume: 1
			}
		];

		const measurements = await loadTimelineCheckMeasurements({ items, tracks, fps: 30 });
		expect(measurements.sourceSilencesByMedia.has(audioMedia.id)).toBe(true);
		expect(measurements.sourceLoudnessByMedia.has(audioMedia.id)).toBe(true);
		expect(measurements.clipBlackEdgesByItem.get('clip-black')).toEqual({
			start: true,
			end: true
		});

		const report = checkTimeline({
			items,
			tracks,
			fps: 30,
			canvasWidth: 160,
			canvasHeight: 90,
			mediaEntries: new Map(mediaPool.order.map((id) => [id, mediaPool.entry(id)!] as const)),
			sourceSilencesByMedia: measurements.sourceSilencesByMedia,
			sourceLoudnessByMedia: measurements.sourceLoudnessByMedia,
			clipBlackEdgesByItem: measurements.clipBlackEdgesByItem,
			checks: ['silent_stretches', 'black_frames']
		});
		expect(report.findings.some((f) => f.check === 'silent_stretches')).toBe(true);
		expect(
			report.findings.some(
				(f) => f.check === 'black_frames' && f.details.kind === 'black_frames_clip_start'
			)
		).toBe(true);
	});
});
