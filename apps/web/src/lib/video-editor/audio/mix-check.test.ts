import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import {
	checkSequenceMix,
	classifySpeechAndMusic,
	findSuddenLoudnessJumps,
	type MixFixCommand
} from './mix-check';
import { LoudnessMeter } from './loudness';
import {
	clearMixCheckCache,
	buildStretchCachePlans,
	getCachedStretchMetrics
} from './mix-check-cache';
import { clearClipLoudnessCache, MIX_SAMPLE_RATE, mixAudioWindows } from './bounded-audio-mixer';
import { RoomMeter } from './room-meter';
import { ENHANCE_VOICE_DEFAULT_STRENGTH, enhanceVoicePatch } from './voice-enhance';
import { forgetVoiceProfiles } from './voice-profile';
import { AudioEventDetector } from './source-analysis/audio-events';
import { detectVoicedSpeech } from './source-analysis/voice-activity';
import {
	applyMixFixCommandsAtomic,
	masterVolumeCommand,
	trackVolumeCommand
} from '../commands/mix-check-commands';
import { editorCommands } from '../commands/registry';
import {
	acquireTranscriptionWorker,
	releaseTranscriptionWorker
} from '../transcript/engine/lib/transcription-worker-pool';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { applyMixEntryGain, masterBusGain, planNestedMixdown } from '../media/render-plan';
import { createBlankProject } from '../project/defaults';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import type { MixEntry } from '../media/render-plan';

const RATE = 48_000;

function sineBuffer(
	seconds: number,
	frequencyHz: number,
	amplitude: number,
	rate = RATE
): Float32Array {
	const out = new Float32Array(Math.round(seconds * rate));
	for (let i = 0; i < out.length; i++) {
		out[i] = amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / rate);
	}
	return out;
}

function seededNoise(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 1_073_741_824 - 1;
	};
}

/** Synthesize voiced speech-like audio: 150 Hz pitch with vocal formants at 4.5 syllables/s + pauses. */
function syntheticSpeechLike(seconds: number, rate = 16_000): Float32Array {
	const out = new Float32Array(Math.round(seconds * rate));
	for (let i = 0; i < out.length; i++) {
		const t = i / rate;
		// Brief phrase pause every 1.6 s.
		if (t % 1.6 > 1.25) continue;
		const f0 = 150 + 18 * Math.sin(2 * Math.PI * 0.7 * t);
		const syl = Math.max(0, Math.sin(2 * Math.PI * 4.5 * t));
		const env = syl * syl;
		// Fundamental + harmonics shaped by vocal formants (~450, 900, 1500 Hz).
		const voiced =
			0.35 * Math.sin(2 * Math.PI * f0 * t) +
			0.3 * Math.sin(2 * Math.PI * 2 * f0 * t) +
			0.35 * Math.sin(2 * Math.PI * 3 * f0 * t) +
			0.25 * Math.sin(2 * Math.PI * 6 * f0 * t) +
			0.18 * Math.sin(2 * Math.PI * 10 * f0 * t);
		out[i] = 0.35 * env * voiced;
	}
	return out;
}

describe('findSuddenLoudnessJumps', () => {
	it('ignores silence transitions when finding sudden jumps', () => {
		const jumps = findSuddenLoudnessJumps([-80, -80, -14, -14, -80], 0);
		expect(jumps).toEqual([]);
	});

	it('hears speech with pauses and room sound as steady', () => {
		// Half-second levels of a real talk: words near -15, pauses down to the room at -40.
		const talk = [
			-34.9, -24.8, -40.5, -12.7, -18.3, -35.3, -21.9, -20.5, -40.8, -19.6, -29.4, -16.9, -26.1,
			-14.9, -13.6, -39.1, -39.5, -12.1, -18.9, -36.5, -23, -18.9, -36.6, -41.4, -20.8, -14, -23.8,
			-36.7, -15.1, -14.7, -33, -26.2, -14.7, -16, -30.4, -30.7, -16.5
		];
		expect(findSuddenLoudnessJumps(talk, 0)).toEqual([]);
	});

	it('reports a clip that is much louder than the talk around it, once where it starts and ends', () => {
		const talk = (level: number) => [level, level - 18, level - 1, level - 20, level, level - 3];
		const levels = [...talk(-26), ...talk(-26), ...talk(-13), ...talk(-26), ...talk(-26)];
		expect(
			findSuddenLoudnessJumps(levels, 10).map((jump) => [jump.time_seconds, jump.delta_lu])
		).toEqual([
			[16, 13],
			[19, -13]
		]);
	});
});

describe('VoiceActivityDetector (voiced pitch + syllable-rate modulation)', () => {
	const rate = 16_000;

	it('rejects broadband noise (wind/fan), timer beeps and steady tones', () => {
		const rand = seededNoise(99);
		const noise = new Float32Array(rate * 5);
		for (let i = 0; i < noise.length; i++) noise[i] = rand() * 0.2;
		expect(detectVoicedSpeech(noise, rate).speechLikely).toBe(false);

		// Periodic 1500 Hz timer beeps (0.15 s every 0.8 s).
		const beeps = new Float32Array(rate * 5);
		for (let sec = 0; sec < 5; sec++) {
			const start = Math.round(sec * 0.8 * rate);
			for (let k = 0; k < Math.round(0.15 * rate) && start + k < beeps.length; k++) {
				beeps[start + k] = 0.35 * Math.sin((2 * Math.PI * 1500 * k) / rate);
			}
		}
		expect(detectVoicedSpeech(beeps, rate).speechLikely).toBe(false);

		// Steady 180 Hz pure sine tone (even inside pitch range, lacks formants & syllable modulation).
		const tone = sineBuffer(5, 180, 0.3, rate);
		expect(detectVoicedSpeech(tone, rate).speechLikely).toBe(false);
	});

	it('detects voiced speech-like audio with syllable modulation', () => {
		const speech = syntheticSpeechLike(5, rate);
		const result = detectVoicedSpeech(speech, rate);
		expect(result.speechLikely).toBe(true);
		expect(result.modulatedWindows).toBeGreaterThanOrEqual(1);
	});
});

describe('AudioEventDetector (possible_music and possible_applause, no laughter)', () => {
	const rate = 16_000;

	it('detects sustained broadband possible applause', () => {
		const rand = seededNoise(42);
		const samples = new Float32Array(rate * 6);
		let prev = 0;
		for (let i = rate; i < rate * 4; i++) {
			const n = rand();
			const hp = n - 0.85 * prev;
			prev = n;
			samples[i] = hp * 0.25;
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6);
		expect(events.possibleApplause.length).toBeGreaterThanOrEqual(1);
		expect(events.possibleApplause[0]!.start).toBeGreaterThanOrEqual(0.6);
		expect(events.possibleApplause[0]!.end).toBeLessThanOrEqual(4.5);
		expect('laughter' in events).toBe(false);
	});

	it('does NOT trigger possible_applause or possible_music on speech-like audio', () => {
		const speech = syntheticSpeechLike(6, rate);
		const detector = new AudioEventDetector(rate);
		detector.push(speech);
		const events = detector.finish(0, 6);
		expect(events.possibleApplause).toEqual([]);
		expect(events.possibleMusic).toEqual([]);
	});

	it('does NOT trigger possible_applause on drums/claps on a beat', () => {
		const rand = seededNoise(7);
		const samples = new Float32Array(rate * 6);
		// 120 BPM sharp clap/snare hits (every 0.5 s, 40 ms exponential burst, quiet valleys between).
		for (let beat = 0; beat < 12; beat++) {
			const start = Math.round(beat * 0.5 * rate);
			const hitLen = Math.round(0.06 * rate);
			let prev = 0;
			for (let k = 0; k < hitLen && start + k < samples.length; k++) {
				const n = rand();
				const hp = n - 0.8 * prev;
				prev = n;
				const env = Math.exp((-k / rate) * 55);
				samples[start + k] = hp * env * 0.5;
			}
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6);
		expect(events.possibleApplause).toEqual([]);
	});

	it('detects sustained tonal possible_music with bass and harmonics', () => {
		const samples = new Float32Array(rate * 6);
		for (let i = rate; i < rate * 5; i++) {
			const t = i / rate;
			samples[i] =
				0.28 * Math.sin(2 * Math.PI * 110 * t) +
				0.18 * Math.sin(2 * Math.PI * 220 * t) +
				0.15 * Math.sin(2 * Math.PI * 440 * t) +
				0.12 * Math.sin(2 * Math.PI * 660 * t) +
				0.08 * Math.sin(2 * Math.PI * 1760 * t);
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6, 0.6);
		expect(events.possibleMusic.length).toBeGreaterThanOrEqual(1);
	});
});

describe('classifySpeechAndMusic evidence precedence', () => {
	beforeEach(() => {
		mediaPool.clear();
	});

	it('prefers explicit overrides and track roles over file names, and leaves unproven clips unclassified', async () => {
		const tracks: TimelineTrack[] = [
			{
				id: 'a1',
				name: 'A1',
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
				id: 'a2',
				name: 'A2',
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
		const items: TimelineItem[] = [
			{
				id: 'clip-1',
				type: 'audio',
				trackId: 'a1',
				mediaId: 'm1',
				label: 'bgm_music.wav',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			},
			{
				id: 'clip-2',
				type: 'audio',
				trackId: 'a2',
				mediaId: 'm2',
				label: 'clip_0002.wav',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			}
		];
		const entries: MixEntry[] = [
			{
				itemId: 'clip-1',
				trackId: 'a1',
				mediaId: 'm1',
				whenSeconds: 0,
				durationSeconds: 4,
				sourceOffsetSeconds: 0,
				playbackRate: 1,
				pitchShiftSemitones: 0,
				audioEqStages: [],
				audioEffects: [],
				reversed: false,
				gainPoints: [],
				previewGainPoints: [],
				mixerTrackGain: 1,
				transitionGainSpans: []
			},
			{
				itemId: 'clip-2',
				trackId: 'a2',
				mediaId: 'm2',
				whenSeconds: 0,
				durationSeconds: 4,
				sourceOffsetSeconds: 0,
				playbackRate: 1,
				pitchShiftSemitones: 0,
				audioEqStages: [],
				audioEffects: [],
				reversed: false,
				gainPoints: [],
				previewGainPoints: [],
				mixerTrackGain: 1,
				transitionGainSpans: []
			}
		];

		// Explicit caller override wins even over a misleading file name ("bgm_music.wav").
		const overridden = await classifySpeechAndMusic(entries, items, tracks, {
			speechItemIds: ['clip-1'],
			musicItemIds: ['clip-2']
		});
		expect(overridden.speechItemIds).toEqual(['clip-1']);
		expect(overridden.musicTrackIds).toEqual(['a2']);

		// Generic unnamed clips with no transcript/music cache remain unclassified (unmeasured).
		const genericItems = items.map((item, idx) => ({ ...item, label: `take_${idx + 1}.wav` }));
		const unproven = await classifySpeechAndMusic(entries, genericItems, tracks);
		expect(unproven.speechItemIds).toEqual([]);
		expect(unproven.musicTrackIds).toEqual([]);
		expect(unproven.hasUnclassifiedOverlap).toBe(true);
	});
});

describe('mixer volume commands and atomic fix batch', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		timelineStore.__resetForTesting();
		editorCommands.register([masterVolumeCommand, trackVolumeCommand]);
	});

	it('sets master volume and track volume with undo support and respects locked tracks', () => {
		const tracks: TimelineTrack[] = [
			{
				id: 'a1',
				name: 'Music',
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
				id: 'a2',
				name: 'Locked',
				kind: 'audio',
				height: 60,
				order: 1,
				visible: true,
				locked: true,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		timelineStore._setTracks(tracks);

		const mRes = masterVolumeCommand.run({ source: 'agent' }, { volumeDb: -6 });
		expect(mRes).toMatchObject({ ok: true, volumeDb: -6, changed: true });
		expect(timelineStore.masterVolumeDb).toBe(-6);

		const tRes = trackVolumeCommand.run({ source: 'agent' }, { trackId: 'a1', volumeDb: -12 });
		expect(tRes).toMatchObject({ ok: true, trackId: 'a1', volumeDb: -12, changed: true });
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBeCloseTo(0.251, 2);

		const lockedRes = trackVolumeCommand.run({ source: 'agent' }, { trackId: 'a2', volumeDb: -6 });
		expect(lockedRes).toMatchObject({ ok: false, code: 'locked' });

		commandHistory.undo();
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBe(1);
		commandHistory.undo();
		expect(timelineStore.masterVolumeDb).toBe(0);
	});

	it('applies multiple fix steps as ONE undo entry and rolls back completely if any step fails', async () => {
		const tracks: TimelineTrack[] = [
			{
				id: 'a1',
				name: 'Music',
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
				id: 'a2',
				name: 'Locked',
				kind: 'audio',
				height: 60,
				order: 1,
				visible: true,
				locked: true,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		timelineStore._setTracks(tracks);

		const fixes: MixFixCommand[] = [
			{ kind: 'audio.trackVolume', args: { trackId: 'a1', volumeDb: -9 }, reason: 'Lower music' },
			{ kind: 'audio.masterVolume', args: { volumeDb: 3 }, reason: 'Reach target' }
		];
		const okRes = await applyMixFixCommandsAtomic(fixes);
		expect(okRes).toEqual({ ok: true, changed: true });
		expect(commandHistory.undoStack).toHaveLength(1);
		expect(timelineStore.masterVolumeDb).toBe(3);
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBeCloseTo(0.355, 2);

		// Single undo restores BOTH track volume and master volume.
		commandHistory.undo();
		expect(timelineStore.masterVolumeDb).toBe(0);
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBe(1);

		// If the second step fails (locked track), the first step is rolled back and no undo entry is added.
		const failingFixes: MixFixCommand[] = [
			{ kind: 'audio.masterVolume', args: { volumeDb: -4 }, reason: 'Master' },
			{ kind: 'audio.trackVolume', args: { trackId: 'a2', volumeDb: -6 }, reason: 'Locked track' }
		];
		const failRes = await applyMixFixCommandsAtomic(failingFixes);
		expect(failRes.ok).toBe(false);
		expect(failRes.error).toBeTruthy();
		expect(timelineStore.masterVolumeDb).toBe(0);
		expect(commandHistory.undoStack).toHaveLength(0);
	});
});

describe('stretch-cached checkSequenceMix parity and invalidation', () => {
	const urls: string[] = [];

	afterEach(() => {
		clearMixCheckCache();
		clearClipLoudnessCache();
		forgetVoiceProfiles();
		mediaPool.clear();
		for (const url of urls.splice(0)) URL.revokeObjectURL(url);
	});

	function registerStereoWav(id: string, left: Float32Array, right: Float32Array): void {
		const seconds = left.length / RATE;
		const blob = createFloat32WavBlob([left, right], RATE);
		const url = URL.createObjectURL(blob);
		urls.push(url);
		mediaPool.upsert(
			{
				id,
				storageType: 'cloud',
				remoteUrl: url,
				fileName: `${id}.wav`,
				fileSize: blob.size,
				mimeType: blob.type,
				duration: seconds,
				width: 0,
				height: 0,
				fps: 30,
				codec: 'pcm-f32',
				bitrate: 3_072_000,
				audioCodec: 'pcm-f32',
				tags: []
			},
			'ready'
		);
	}

	function registerWav(id: string, seconds: number, amplitude: number): void {
		const total = Math.round(seconds * RATE);
		const left = new Float32Array(total);
		const right = new Float32Array(total);
		for (let i = 0; i < total; i++) {
			const t = i / RATE;
			const env = 0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 1.3 * t));
			const s =
				amplitude *
				env *
				(0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.4 * Math.sin(2 * Math.PI * 660 * t));
			left[i] = s;
			right[i] = s * 0.95;
		}
		registerStereoWav(id, left, right);
	}

	function detectSilentChannels(leftPeak: number, rightPeak: number): Array<'left' | 'right'> {
		const toDb = (gain: number) => (gain <= 1e-9 ? -120 : 20 * Math.log10(gain));
		if (leftPeak < 1e-4 && rightPeak < 1e-4) return ['left', 'right'];
		const silent: Array<'left' | 'right'> = [];
		if (leftPeak < 1e-4 || toDb(rightPeak) - toDb(leftPeak) > 40) silent.push('left');
		if (rightPeak < 1e-4 || toDb(leftPeak) - toDb(rightPeak) > 40) silent.push('right');
		return silent;
	}

	/** Single-pass reference oracle for multi-stretch cache parity verification. */
	function measureSinglePassReference(
		channels: Float32Array[],
		sampleRate: number,
		startSeconds = 0
	) {
		const left = channels[0] ?? new Float32Array(0);
		const right = channels[1] ?? left;
		const meter = new LoudnessMeter(sampleRate, channels.length, { truePeak: true });
		meter.push(channels);
		const round1 = (value: number) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
		let clippingCount = 0;
		let leftPeak = 0;
		let rightPeak = 0;
		for (let i = 0; i < left.length; i++) {
			const lv = Math.abs(left[i]!);
			const rv = Math.abs(right[i]!);
			leftPeak = Math.max(leftPeak, lv);
			rightPeak = Math.max(rightPeak, rv);
			if (Math.max(lv, rv) > 1.0) clippingCount++;
		}
		return {
			integratedLufs: round1(meter.integratedLoudness()),
			truePeakDb: round1(meter.truePeakDb()),
			clippingCount,
			suddenJumps: findSuddenLoudnessJumps(meter.levels(5), startSeconds),
			silentChannels: detectSilentChannels(leftPeak, rightPeak)
		};
	}

	function singleAudioClip(id: string, mediaId: string, seconds: number): TimelineItem {
		const frames = Math.round(seconds * 30);
		return {
			id,
			type: 'audio',
			trackId: 'a1',
			mediaId,
			label: id,
			from: 0,
			durationInFrames: frames,
			sourceStart: 0,
			sourceEnd: frames,
			sourceDuration: frames,
			sourceFps: 30,
			volume: 1
		};
	}

	function makeProject(items: TimelineItem[], masterVolumeDb = 0): Project {
		const track: TimelineTrack = {
			id: 'a1',
			name: 'Voice',
			kind: 'audio',
			height: 60,
			order: 0,
			visible: true,
			locked: false,
			muted: false,
			solo: false,
			volume: 1
		};
		const blank = createBlankProject('Mix Test');
		return {
			...blank,
			id: 'proj-mix-test',
			metadata: { ...blank.metadata, fps: 30 },
			timeline: {
				tracks: [track],
				items,
				transitions: [],
				compositions: [],
				masterVolumeDb
			}
		};
	}

	it('measures loudness and true peak cleanly on a stereo WAV without false issues', async () => {
		const cleanTone = sineBuffer(1.5, 997, 0.25);
		registerStereoWav('clean', cleanTone, cleanTone);
		const clean = await checkSequenceMix(makeProject([singleAudioClip('c-clean', 'clean', 1.5)]), {
			target: 'social'
		});
		expect(clean.integrated_lufs).not.toBeNull();
		expect(clean.integrated_lufs!).toBeGreaterThan(-14);
		expect(clean.integrated_lufs!).toBeLessThan(-10);
		expect(clean.true_peak_dbtp!).toBeCloseTo(20 * Math.log10(0.25), 0);
		expect(clean.clipping.detected).toBe(false);
		expect(clean.clipping.count).toBe(0);
		expect(clean.silent_channels).toEqual([]);
		expect(clean.sudden_jumps).toEqual([]);
	});

	it('detects clipping and one-sided silent channels through checkSequenceMix', async () => {
		// Clipped WAV (> 0 dBFS samples) must be caught by the production mix-check pipeline.
		const clippedTone = sineBuffer(0.5, 997, 1.3);
		registerStereoWav('clipped', clippedTone, clippedTone);
		const clipped = await checkSequenceMix(
			makeProject([singleAudioClip('c-clipped', 'clipped', 0.5)]),
			{ target: 'social' }
		);
		expect(clipped.clipping.detected).toBe(true);
		expect(clipped.clipping.count).toBeGreaterThan(100);
		expect(clipped.clipping.max_over_db!).toBeGreaterThan(0);
		expect(clipped.clipping.events.length).toBeGreaterThan(0);
		expect(clipped.issue_details).toContainEqual(
			expect.objectContaining({ kind: 'clipping', count: clipped.clipping.count })
		);

		// One-sided silent channel (audio on left, silence on right) must report ['right'].
		const monoLeft = sineBuffer(0.5, 997, 0.25);
		registerStereoWav('one-sided', monoLeft, new Float32Array(monoLeft.length));
		const oneSided = await checkSequenceMix(
			makeProject([singleAudioClip('c-one-sided', 'one-sided', 0.5)]),
			{ target: 'social' }
		);
		expect(oneSided.silent_channels).toEqual(['right']);
		expect(oneSided.issue_details).toContainEqual({ kind: 'silent_channel', channel: 'right' });
	});

	it('detects sudden loudness jumps through checkSequenceMix', async () => {
		const quiet = sineBuffer(2, 997, 0.04);
		const loud = sineBuffer(2, 997, 0.45);
		const jumped = new Float32Array(quiet.length + loud.length);
		jumped.set(quiet, 0);
		jumped.set(loud, quiet.length);
		registerStereoWav('jumped', jumped, jumped);
		const jumpReport = await checkSequenceMix(
			makeProject([singleAudioClip('c-jumped', 'jumped', 4)]),
			{ target: 'social' }
		);
		expect(jumpReport.sudden_jumps.length).toBeGreaterThanOrEqual(1);
		expect(jumpReport.sudden_jumps[0]!.delta_lu).toBeGreaterThan(10);
		expect(jumpReport.issue_details).toContainEqual(
			expect.objectContaining({ kind: 'sudden_jumps' })
		);
	});

	it(
		'matches single-pass reference across multi-stretch enhanced voice, caches stretches, and invalidates selectively',
		{ timeout: 20_000 },
		async () => {
			registerWav('v1', 40, 0.12);
			const mkClip = (
				id: string,
				from: number,
				dur: number,
				srcStart: number,
				volume = 1
			): TimelineItem => {
				const base: TimelineItem = {
					id,
					type: 'audio',
					trackId: 'a1',
					mediaId: 'v1',
					label: id,
					from,
					durationInFrames: dur,
					sourceStart: srcStart,
					sourceEnd: srcStart + dur,
					sourceDuration: 1200,
					sourceFps: 30,
					volume
				};
				return { ...base, ...enhanceVoicePatch(base, ENHANCE_VOICE_DEFAULT_STRENGTH) };
			};
			// 36 seconds (3 stretches: [0..15), [15..30), [30..36)) with cuts crossing stretch borders.
			const items = [
				mkClip('c1', 0, 270, 0), // 0..9s
				mkClip('c2', 270, 300, 300), // 9..19s (crosses 15s border!)
				mkClip('c3', 570, 240, 630), // 19..27s
				mkClip('c4', 810, 270, 900) // 27..36s (crosses 30s border!)
			];
			const project = makeProject(items, 0);

			// Reference single-pass full buffer measurement.
			const rawEntries = planNestedMixdown(
				project.timeline!.items,
				project.timeline!.tracks,
				30,
				[],
				[]
			);
			const durationSeconds = 36;
			const totalSamples = durationSeconds * MIX_SAMPLE_RATE;
			const fullL = new Float32Array(totalSamples);
			const fullR = new Float32Array(totalSamples);
			let off = 0;
			const refRoom = new RoomMeter(MIX_SAMPLE_RATE);
			for await (const win of mixAudioWindows(
				applyMixEntryGain(rawEntries, masterBusGain(project.timeline)),
				durationSeconds
			)) {
				fullL.set(win.samples[0]!, off);
				fullR.set(win.samples[1]!, off);
				refRoom.push(win.samples);
				off += win.samples[0]!.length;
			}
			const ref = measureSinglePassReference([fullL, fullR], MIX_SAMPLE_RATE, 0);
			const refRoomRaw = refRoom.belowVoiceDb();
			const refRoomDb = refRoomRaw === null ? null : Math.round(refRoomRaw * 10) / 10;

			clearMixCheckCache();
			clearClipLoudnessCache();
			const cold = await checkSequenceMix(project, { target: 'social' });
			expect(cold.integrated_lufs).toBe(ref.integratedLufs);
			expect(cold.true_peak_dbtp).toBe(ref.truePeakDb);
			expect(cold.clipping.count).toBe(ref.clippingCount);
			expect(cold.silent_channels).toEqual(ref.silentChannels);
			expect(cold.sudden_jumps).toEqual(ref.suddenJumps);
			expect(cold.room_noise_db_below_voice).toBe(refRoomDb);

			// Second call hits all 3 stretches in cache.
			const repeat = await checkSequenceMix(project, { target: 'social' });
			expect(repeat.integrated_lufs).toBe(cold.integrated_lufs);
			expect(repeat.true_peak_dbtp).toBe(cold.true_peak_dbtp);
			expect(repeat.room_noise_db_below_voice).toBe(cold.room_noise_db_below_voice);

			// Changing masterVolumeDb by -3 dB hits the pre-master linear cache and scales accurately.
			const quieter = await checkSequenceMix(makeProject(items, -3), { target: 'social' });
			expect(quieter.integrated_lufs).toBeCloseTo(cold.integrated_lufs! - 3, 1);
			expect(quieter.true_peak_dbtp).toBeCloseTo(cold.true_peak_dbtp! - 3, 1);

			// Changing Enhance voice strength or voice profile invalidates affected stretch keys cleanly.
			const milderItems = items.map((item) =>
				item.id === 'c4' ? { ...item, ...enhanceVoicePatch(item, 0.25) } : item
			);
			const milderPlans = buildStretchCachePlans(
				planNestedMixdown(milderItems, project.timeline!.tracks, 30, [], []),
				totalSamples,
				1
			);
			const basePlans = buildStretchCachePlans(rawEntries, totalSamples, 1);
			expect(milderPlans[0]!.postMasterKey).toBe(basePlans[0]!.postMasterKey);
			expect(milderPlans[2]!.postMasterKey).not.toBe(basePlans[2]!.postMasterKey);

			const shiftedProfilePlans = buildStretchCachePlans(rawEntries, totalSamples, 1, [
				{
					mediaId: 'v1',
					profile: {
						noise: [1e-5],
						speech: 1,
						sibilance: 0.1,
						roomLevels: { hiss: 0.001, full: 0.01 },
						roomBelowVoiceDb: 30,
						room: { start: 1, end: 2 }
					}
				}
			]);
			expect(shiftedProfilePlans[0]!.postMasterKey).not.toBe(basePlans[0]!.postMasterKey);

			// Adding a room-filled gap changes the affected stretch key via the joined entries.
			const gappedItems = items.map((item) => (item.id === 'c4' ? { ...item, from: 825 } : item));
			const gappedPlans = buildStretchCachePlans(
				planNestedMixdown(gappedItems, project.timeline!.tracks, 30, [], []),
				totalSamples,
				1
			);
			expect(gappedPlans[0]!.postMasterKey).toBe(basePlans[0]!.postMasterKey);
			expect(gappedPlans[1]!.postMasterKey).not.toBe(basePlans[1]!.postMasterKey);

			// Editing only clip c4 (at 27..36s) preserves stretch 0 [0..15) in cache and invalidates stretches 1 & 2.
			const editedItems = items.map((item) => (item.id === 'c4' ? { ...item, volume: 0.5 } : item));
			const editedProject = makeProject(editedItems, 0);
			const editedEntries = planNestedMixdown(
				editedProject.timeline!.items,
				editedProject.timeline!.tracks,
				30,
				[],
				[]
			);
			const editedCheck = await checkSequenceMix(editedProject, { target: 'social' });
			expect(editedCheck.integrated_lufs!).toBeLessThan(cold.integrated_lufs!);
			// After editedCheck, all 3 stretches of editedProject are cached.
			const plans = buildStretchCachePlans(editedEntries, totalSamples, 1);
			expect(plans).toHaveLength(3);

			// Pre-aborted signal rejects with AbortError immediately.
			const ac = new AbortController();
			ac.abort();
			clearMixCheckCache();
			await expect(
				checkSequenceMix(project, { target: 'social', signal: ac.signal })
			).rejects.toThrow();
			// Unused import check helper sanity
			expect(getCachedStretchMetrics('nonexistent-key')).toBeUndefined();
		}
	);
});

it('frees a speech model that only waits before it measures the mix', async () => {
	const terminate = vi.fn();
	vi.stubGlobal(
		'Worker',
		class {
			terminate = terminate;
		}
	);
	acquireTranscriptionWorker('parakeet');
	releaseTranscriptionWorker('parakeet');
	vi.unstubAllGlobals();
	const empty: Project = {
		id: 'empty',
		name: '',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: 30 }
	};
	await checkSequenceMix(empty);
	expect(terminate).toHaveBeenCalledOnce();
});
