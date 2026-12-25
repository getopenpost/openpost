import { describe, expect, it } from 'vitest';
import {
	chooseMonoWavRate,
	encodeMonoAacAdts,
	encodeMonoPcm16Wav
} from '#lib/editor-agent/audio-preview.ts';
import { formatOverviewLine, type MediaOverviewItem } from '#lib/editor-agent/media-overview.ts';
import { scoreMomentCandidate } from './good-moments';
import {
	measureFramePairMotion,
	measureGreyFrameMetrics,
	type MediaQuickProbe
} from './media-quick-probe';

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
		// Valid ADTS sync header.
		expect(aac[0]).toBe(0xff);
		expect(aac[1]! & 0xf0).toBe(0xf0);
	});
});

describe('media quick probe pixel metrics', () => {
	it('distinguishes black frames, sharp frames, blurry frames and camera shake', () => {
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

		// Localized movement changes only 1 corner tile; background shake stays near zero.
		const shiftedCorner = new Uint8Array(flatBright);
		for (let y = 0; y < 8; y++) {
			for (let x = 0; x < 8; x++) shiftedCorner[y * w + x] = 20;
		}
		const subjectOnly = measureFramePairMotion(flatBright, shiftedCorner, w, h);
		expect(subjectOnly.backgroundShake).toBe(0);
		expect(subjectOnly.motion).toBeGreaterThan(0.1);

		// Global change across every tile registers as camera shake.
		const shaken = new Uint8Array(w * h).fill(60);
		const shakyPair = measureFramePairMotion(flatBright, shaken, w, h);
		expect(shakyPair.backgroundShake).toBeGreaterThan(0.5);
	});
});

describe('media_overview formatting and good moments ranking', () => {
	it('formats one compact scannable line per file with dashes for unmeasured fields', () => {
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

		const unmeasuredLine = formatOverviewLine({
			...item,
			has_speech: null,
			speech_source: 'unmeasured',
			first_words: null,
			loudness_lufs: null,
			camera_shake: null,
			dark: null
		});
		expect(unmeasuredLine).toContain('speech:-');
		expect(unmeasuredLine).toContain('lufs:-');
		expect(unmeasuredLine).toContain('shake:-');
		expect(unmeasuredLine).toContain('dark:-');
	});

	it('ranks speech with laughter and sharp picture above silent dark shaky clips', () => {
		const goodProbe: MediaQuickProbe = {
			version: 1,
			loudnessLufs: -16,
			loudnessMeasured: true,
			speechLikely: true,
			silences: [],
			silencesFullCoverage: true,
			audioEvents: {
				music: [],
				applause: [],
				laughter: [{ start: 4, end: 5.5 }]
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
			facesDetected: null,
			measured: ['loudness_lufs', 'sharpness', 'camera_shake'],
			unmeasured: ['faces (no local face model)']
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
				{ text: 'laughed', startSeconds: 4.1, endSeconds: 4.5 },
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
			audioEvents: { music: [], applause: [], laughter: [] },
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
		expect(good.reasonParts.join(', ')).toContain('laughter');
		expect(good.reasonParts.join(', ')).toContain('sharp well-lit picture');
	});
});
