import { describe, expect, it, afterEach } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	chooseMonoWavRate,
	encodeMonoAacAdts,
	encodeMonoPcm16Wav
} from '#lib/editor-agent/audio-preview.ts';
import {
	formatOverviewLine,
	mediaOverviewForAgent,
	type MediaOverviewItem
} from '#lib/editor-agent/media-overview.ts';
import { mediaPool } from './pool.svelte';
import { findGoodMoments, scoreMomentCandidate } from './good-moments';
import {
	measureBurstCameraShake,
	measureGreyFrameMetrics,
	type MediaQuickProbe
} from './media-quick-probe';

/** Render a textured greyscale pattern shifted by `(ox, oy)` for deterministic camera-motion tests. */
function shiftedTextureFrame(w: number, h: number, ox: number, oy: number, seed = 0): Uint8Array {
	const frame = new Uint8Array(w * h);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const sx = x - ox;
			const sy = y - oy;
			// Multi-frequency scene texture with crisp landmarks so block-matching locks uniquely.
			const v =
				128 +
				55 * Math.sin((sx + seed * 7) * 0.45) * Math.cos((sy + seed * 11) * 0.4) +
				45 * Math.sin(sx * 0.9 - sy * 0.6 + seed * 3);
			frame[y * w + x] = Math.max(0, Math.min(255, Math.round(v)));
		}
	}
	return frame;
}

describe('compact preview_audio encoding', () => {
	it('fits 60 seconds of mono WAV and mono AAC cleanly inside the 1 MB relay audio budget', () => {
		expect(chooseMonoWavRate(15)).toBe(16_000);
		expect(chooseMonoWavRate(35)).toBe(12_000);
		expect(chooseMonoWavRate(60)).toBe(8_000);

		const wavRate = chooseMonoWavRate(60);
		const samples60s = new Float32Array(wavRate * 60);
		for (let i = 0; i < samples60s.length; i++) {
			samples60s[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / wavRate);
		}
		const wav = encodeMonoPcm16Wav(samples60s, wavRate);
		expect(wav.length).toBeLessThanOrEqual(980_000);
		expect(new TextDecoder('ascii').decode(wav.subarray(0, 4))).toBe('RIFF');
		expect(new TextDecoder('ascii').decode(wav.subarray(8, 12))).toBe('WAVE');

		const aacRate = 24_000;
		const samples10s = new Float32Array(aacRate * 10);
		for (let i = 0; i < samples10s.length; i++) {
			samples10s[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / aacRate);
		}
		const aac = encodeMonoAacAdts(samples10s, aacRate);
		expect(aac.length).toBeGreaterThan(1000);
		expect(aac.length).toBeLessThan(100_000);
		expect(aac[0]).toBe(0xff);
		expect(aac[1]! & 0xf0).toBe(0xf0);
	});
});

describe('media quick probe pixel metrics and burst camera shake', () => {
	it('distinguishes black frames, sharp frames and blurry frames', () => {
		const w = 32;
		const h = 24;
		const black = new Uint8Array(w * h);
		const blackMetrics = measureGreyFrameMetrics(black, w, h, 0);
		expect(blackMetrics.isBlack).toBe(true);
		expect(blackMetrics.meanLuma).toBe(0);

		const flatBright = new Uint8Array(w * h).fill(180);
		const flatMetrics = measureGreyFrameMetrics(flatBright, w, h, 1);
		expect(flatMetrics.isBlack).toBe(false);
		expect(flatMetrics.sharpness).toBe(0);

		const checker = new Uint8Array(w * h);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				checker[y * w + x] = (x + y) % 2 === 0 ? 220 : 40;
			}
		}
		const sharpMetrics = measureGreyFrameMetrics(checker, w, h, 2);
		expect(sharpMetrics.isBlack).toBe(false);
		expect(sharpMetrics.sharpness).toBeGreaterThan(0.8);
	});

	it('scores a steady shot with a hard cut in the middle as LOW shake', () => {
		const w = 48;
		const h = 36;
		const sceneA = shiftedTextureFrame(w, h, 0, 0, 1);
		const sceneB = new Uint8Array(w * h).fill(230); // completely different bright scene
		// Burst 1: steady A, Burst 2: hard cut from A to B in the middle, Burst 3: steady B.
		const burst1 = [sceneA, sceneA, sceneA, sceneA, sceneA, sceneA];
		const burst2 = [sceneA, sceneA, sceneA, sceneB, sceneB, sceneB];
		const burst3 = [sceneB, sceneB, sceneB, sceneB, sceneB, sceneB];

		const result = measureBurstCameraShake([burst1, burst2, burst3], w, h);
		expect(result.measured).toBe(true);
		expect(result.cameraShake).toBe('low');
		expect(result.cameraShakeScore!).toBeLessThan(0.1);
	});

	it('scores a smooth constant-velocity pan as LOW shake', () => {
		const w = 48;
		const h = 36;
		// Smooth pan of +2 px horizontally on every consecutive frame.
		const panBurst = Array.from({ length: 7 }, (_, i) => shiftedTextureFrame(w, h, i * 2, 0, 2));
		const result = measureBurstCameraShake([panBurst, panBurst, panBurst], w, h);
		expect(result.measured).toBe(true);
		expect(result.cameraShake).toBe('low');
		expect(result.cameraShakeScore!).toBeLessThan(0.1);
	});

	it('scores jittered frames with reversing shifts as HIGH shake', () => {
		const w = 48;
		const h = 36;
		const offsets: Array<[number, number]> = [
			[0, 0],
			[3, -2],
			[-2, 3],
			[3, -1],
			[-3, 2],
			[2, -3],
			[-2, 2]
		];
		const jitterBurst = offsets.map(([dx, dy]) => shiftedTextureFrame(w, h, dx, dy, 3));
		const result = measureBurstCameraShake([jitterBurst, jitterBurst], w, h);
		expect(result.measured).toBe(true);
		expect(result.cameraShake).toBe('high');
		expect(result.cameraShakeScore!).toBeGreaterThanOrEqual(0.45);
	});

	it('reports unmeasured when frame bursts cannot be read', () => {
		const result = measureBurstCameraShake([], 48, 36);
		expect(result.measured).toBe(false);
		expect(result.cameraShake).toBeNull();
		expect(result.cameraShakeScore).toBeNull();
	});
});

describe('media_overview formatting and good moments ranking', () => {
	it('formats one compact scannable line per file and marks unreadable files explicitly', () => {
		const item: MediaOverviewItem = {
			index: 1,
			media_id: 'm1',
			file_name: 'intro.mp4',
			path: 'day-1/intro.mp4',
			kind: 'video',
			duration_seconds: 12.5,
			file_size_bytes: 5 * 1024 * 1024,
			fps: 30,
			width_px: 1920,
			height_px: 1080,
			recorded_at: '2026-10-02T14:20:00Z',
			has_speech: true,
			speech_source: 'transcript',
			first_words: 'Welcome to the launch demo',
			loudness_lufs: -15.4,
			camera_shake: 'low',
			darkness: 0.3,
			dark: false,
			sharpness: 0.72,
			measured: ['metadata', 'transcript', 'loudness_lufs'],
			unmeasured: []
		};
		const line = formatOverviewLine(item);
		expect(line).toContain('day-1/intro.mp4');
		expect(line).toContain('12.5s');
		expect(line).toContain('5.0MB');
		expect(line).toContain('30fps');
		expect(line).toContain('speech:"Welcome to the launch demo"');
		expect(line).toContain('-15.4 LUFS');
		expect(line).toContain('shake:low');
		expect(line).toContain('dark:no');

		const unreadableLine = formatOverviewLine({
			...item,
			unreadable: true,
			error: 'Unsupported container'
		});
		expect(unreadableLine).toContain('unreadable:Unsupported container');
	});

	it('ranks speech with possible applause above silent dark shaky clips and omits shake reasons when unmeasured', () => {
		const goodProbe: MediaQuickProbe = {
			version: 2,
			loudnessLufs: -16,
			loudnessMeasured: true,
			speechLikely: true,
			silences: [],
			silencesFullCoverage: true,
			audioEvents: {
				possibleMusic: [],
				possibleApplause: [{ start: 4, end: 5.5 }]
			},
			darkness: 0.35,
			dark: false,
			sharpness: 0.78,
			cameraShake: 'low',
			cameraShakeScore: 0.08,
			motionScore: 0.3,
			blackStart: false,
			blackEnd: false,
			frameMetrics: [
				{ timeSeconds: 3, meanLuma: 140, p95Luma: 210, sharpness: 0.78, isBlack: false }
			],
			measured: ['loudness_lufs', 'sharpness', 'camera_shake'],
			unmeasured: []
		};

		const good = scoreMomentCandidate({
			mediaId: 'm1',
			fileName: 'good.mp4',
			start: 2,
			end: 7,
			words: [
				{ text: 'We', startSeconds: 2.1, endSeconds: 2.3 },
				{ text: 'shipped', startSeconds: 2.3, endSeconds: 2.7 },
				{ text: 'it', startSeconds: 2.7, endSeconds: 2.9 },
				{ text: 'today', startSeconds: 3.0, endSeconds: 3.4 },
				{ text: 'and', startSeconds: 3.5, endSeconds: 3.7 },
				{ text: 'everyone', startSeconds: 3.7, endSeconds: 4.1 },
				{ text: 'clapped', startSeconds: 4.1, endSeconds: 4.5 },
				{ text: 'out', startSeconds: 4.6, endSeconds: 4.8 },
				{ text: 'loud', startSeconds: 4.8, endSeconds: 5.2 }
			],
			audio: null,
			motion: null,
			probe: goodProbe
		});

		const badProbe: MediaQuickProbe = {
			...goodProbe,
			loudnessLufs: -65,
			speechLikely: false,
			silences: [{ start: 0, end: 10 }],
			audioEvents: { possibleMusic: [], possibleApplause: [] },
			darkness: 0.96,
			dark: true,
			sharpness: 0.02,
			cameraShake: 'high',
			cameraShakeScore: 0.75,
			motionScore: 0.02,
			frameMetrics: [{ timeSeconds: 3, meanLuma: 5, p95Luma: 10, sharpness: 0.02, isBlack: true }]
		};

		const bad = scoreMomentCandidate({
			mediaId: 'm2',
			fileName: 'bad.mp4',
			start: 2,
			end: 7,
			words: [],
			audio: null,
			motion: null,
			probe: badProbe
		});

		expect(good.score).toBeGreaterThan(bad.score + 50);
		expect(good.reasonParts.join(', ')).toContain('clear speech');
		expect(good.reasonParts.join(', ')).toContain('possible applause');
		expect(good.reasonParts.join(', ')).toContain('sharp well-lit picture');
		expect(good.reasonParts.join(', ')).toContain('steady camera');

		// When camera_shake was NOT measured, never emit 'steady camera' or 'camera shake'.
		const unmeasuredShake = scoreMomentCandidate({
			mediaId: 'm3',
			fileName: 'noshake.mp4',
			start: 2,
			end: 7,
			words: [],
			audio: null,
			motion: null,
			probe: {
				...goodProbe,
				cameraShake: null,
				cameraShakeScore: null,
				measured: ['loudness_lufs', 'sharpness']
			}
		});
		expect(unmeasuredShake.reasonParts).not.toContain('steady camera');
		expect(unmeasuredShake.reasonParts).not.toContain('camera shake');
		expect(unmeasuredShake.signals.stability).toBe(0);
	});

	afterEach(() => {
		mediaPool.clear();
	});

	it('reports total_files and next_offset past 200 files, keeps lines compact, and honours abort signals', async () => {
		const many: MediaMetadata[] = Array.from({ length: 205 }, (_, i) => ({
			id: `m-${String(i + 1).padStart(4, '0')}`,
			storageType: 'handle',
			fileName: `C${1000 + i}.MP4`,
			sourcePath: `day-1/cam-a/C${1000 + i}.MP4`,
			fileSize: 42_500_000,
			mimeType: 'video/mp4',
			duration: 18.4,
			width: 1920,
			height: 1080,
			fps: 29.97,
			codec: 'avc',
			audioCodec: 'aac',
			hasAudio: true,
			bitrate: 18_000_000,
			recordedAt: '2026-10-02T14:20:00Z',
			tags: []
		}));
		mediaPool.loadAll(many);
		const storage = { kind: 'local' as const, root: null };

		const page1Lines = await mediaOverviewForAgent({ measure: 'cached' }, storage);
		expect(page1Lines.total_files).toBe(205);
		expect(page1Lines.file_count).toBe(200);
		expect(page1Lines.truncated).toBe(true);
		expect(page1Lines.next_offset).toBe(200);
		expect(String(page1Lines.next)).toContain('offset 200');
		expect(Array.isArray(page1Lines.lines)).toBe(true);
		expect(page1Lines.files).toBeUndefined();

		const page1Full = await mediaOverviewForAgent({ measure: 'cached', detail: 'full' }, storage);
		expect(page1Full.lines).toBeUndefined();
		expect(Array.isArray(page1Full.files)).toBe(true);

		const linesBytes = new TextEncoder().encode(JSON.stringify(page1Lines)).length;
		const fullBytes = new TextEncoder().encode(JSON.stringify(page1Full)).length;
		// Compact lines payload stays dramatically smaller than full structured records for 200 files.
		expect(linesBytes).toBeLessThan(fullBytes / 3);
		expect(linesBytes).toBeLessThan(35_000);

		const page2 = await mediaOverviewForAgent({ measure: 'cached', offset: 200 }, storage);
		expect(page2.total_files).toBe(205);
		expect(page2.file_count).toBe(5);
		expect(page2.truncated).toBe(false);

		// Aborting findGoodMoments propagates AbortError immediately.
		const ac = new AbortController();
		ac.abort();
		await expect(findGoodMoments(many.slice(0, 3), { signal: ac.signal })).rejects.toThrow();
	});
});
