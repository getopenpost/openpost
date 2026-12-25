/**
 * Measures one source's audio in a single streaming pass: loudness, quiet and
 * active ranges, tempo and timer beeps. Runs inside `source-audio.worker.ts`;
 * memory stays bounded for recordings of any length.
 */
import { BeatAnalyzer } from '../beat-detection/analyzer';
import { mixChannelsSync } from '../channel-mix';
import { LoudnessMeter } from '../loudness';
import { AudioEventDetector, type DetectedAudioEvents } from './audio-events';
import { BeepDetector, type Beep } from './beeps';
import { beepIntervals, type IntervalRun } from './intervals';
import { VoiceActivityDetector } from './voice-activity';

export interface TimeRange {
	start: number;
	end: number;
}

interface ActivityRanges {
	silences: TimeRange[];
	sounds: TimeRange[];
}

export interface SourceTempo {
	bpm: number;
	confidence: number;
	alternatives: number[];
	firstDownbeatSeconds: number;
	/** The part of the source that was listened to. */
	window: TimeRange;
}

export interface SourceAudioAnalysis {
	range: TimeRange;
	tempo: SourceTempo | null;
	/** Null when the whole range is silent. */
	integratedLufs: number | null;
	levels: { windowSeconds: number; lufs: number[] };
	quietBelowLufs: number;
	silences: TimeRange[];
	sounds: TimeRange[];
	beeps: Beep[];
	intervals: IntervalRun[];
	events?: DetectedAudioEvents;
	speechLikely?: boolean | null;
}

const TEMPO_SECONDS = 90;
const DETECTION_RATE = 16_000;
const MAX_LEVELS = 120;
const STEP_SECONDS = 0.1;
/** Quiet is this far below the source's own loudness, and never above the floor. */
const QUIET_BELOW_LOUDNESS_LU = 20;
const QUIET_FLOOR_LUFS = -60;
const MIN_SILENCE_SECONDS = 0.5;
const MIN_SOUND_SECONDS = 0.3;

/** Averages neighbouring samples, which also keeps cymbals from folding into the beep bands. */
function decimate(samples: Float32Array, factor: number): Float32Array {
	if (factor === 1) return samples;
	const result = new Float32Array(Math.floor(samples.length / factor));
	for (let index = 0; index < result.length; index++) {
		let sum = 0;
		for (let near = 0; near < factor; near++) sum += samples[index * factor + near]!;
		result[index] = sum / factor;
	}
	return result;
}

/** Alternating quiet and active ranges. Short gaps and clicks join their surroundings. */
export function quietRanges(
	levels: readonly number[],
	threshold: number,
	range: TimeRange
): ActivityRanges {
	const spans: Array<{ quiet: boolean; steps: number }> = [];
	const add = (quiet: boolean, steps: number) => {
		const last = spans.at(-1);
		if (last?.quiet === quiet) last.steps += steps;
		else spans.push({ quiet, steps });
	};
	const joined = (minimum: number, quiet: boolean) => {
		const current = spans.splice(0);
		for (const span of current)
			add(
				span.quiet === quiet && span.steps * STEP_SECONDS < minimum - 1e-9 ? !quiet : span.quiet,
				span.steps
			);
	};
	for (const level of levels) add(level < threshold, 1);
	joined(MIN_SOUND_SECONDS, false);
	joined(MIN_SILENCE_SECONDS, true);
	const silences: TimeRange[] = [];
	const sounds: TimeRange[] = [];
	let step = 0;
	for (const [index, { quiet, steps }] of spans.entries()) {
		const start = range.start + step * STEP_SECONDS;
		step += steps;
		const end = index === spans.length - 1 ? range.end : range.start + step * STEP_SECONDS;
		(quiet ? silences : sounds).push({ start, end });
	}
	return { silences, sounds };
}

export class SourceAudioAnalyzer {
	private readonly meter: LoudnessMeter;
	private readonly beeps: BeepDetector;
	private readonly events: AudioEventDetector;
	private readonly voice: VoiceActivityDetector;
	private readonly factor: number;
	private readonly tempoWindow: TimeRange;
	private readonly tempoSamples: Float32Array;
	private position = 0;

	constructor(
		private readonly sampleRate: number,
		channelCount: number,
		private readonly range: TimeRange
	) {
		this.meter = new LoudnessMeter(sampleRate, channelCount, { truePeak: false });
		this.factor = SourceAudioAnalyzer.blockMultiple(sampleRate);
		this.beeps = new BeepDetector(sampleRate / this.factor);
		this.events = new AudioEventDetector(sampleRate / this.factor);
		this.voice = new VoiceActivityDetector(sampleRate / this.factor);
		const middle = (range.start + range.end) / 2;
		this.tempoWindow = {
			start: Math.max(range.start, middle - TEMPO_SECONDS / 2),
			end: Math.min(range.end, middle + TEMPO_SECONDS / 2)
		};
		this.tempoSamples = new Float32Array(
			Math.floor((this.tempoWindow.end - this.tempoWindow.start) * sampleRate)
		);
	}

	/** Blocks passed to `push` have a length divisible by this, except the last. */
	static blockMultiple(sampleRate: number): number {
		return Math.max(1, Math.round(sampleRate / DETECTION_RATE));
	}

	push(channels: Float32Array[]): void {
		this.meter.push(channels);
		const mono = mixChannelsSync(channels);
		const decimated = decimate(mono, this.factor);
		this.beeps.push(decimated);
		this.events.push(decimated);
		this.voice.push(decimated);
		const offset =
			this.position - Math.round((this.tempoWindow.start - this.range.start) * this.sampleRate);
		const from = Math.max(0, -offset);
		const to = Math.min(mono.length, this.tempoSamples.length - offset);
		if (to > from) this.tempoSamples.set(mono.subarray(from, to), offset + from);
		this.position += mono.length;
	}

	async finish(): Promise<SourceAudioAnalysis> {
		const { range, tempoWindow } = this;
		const integrated = this.meter.integratedLoudness();
		const loud = Number.isFinite(integrated);
		const quietBelowLufs = Math.max(
			QUIET_FLOOR_LUFS,
			loud ? integrated - QUIET_BELOW_LOUDNESS_LU : QUIET_FLOOR_LUFS
		);
		const steps = this.meter.levels(1);
		const windowSteps = Math.max(1, Math.ceil(steps.length / MAX_LEVELS));
		const beeps = this.beeps
			.finish()
			.map((beep) => ({ ...beep, timeSeconds: range.start + beep.timeSeconds }));
		const rhythm = await new BeatAnalyzer().analyzeChannelData(
			this.tempoSamples,
			this.sampleRate,
			tempoWindow.end - tempoWindow.start
		);
		return {
			range,
			tempo:
				rhythm.bpm > 0
					? {
							bpm: rhythm.bpm,
							confidence: rhythm.confidence,
							alternatives: rhythm.alternatives,
							firstDownbeatSeconds: tempoWindow.start + (rhythm.downbeats[0] ?? 0),
							window: tempoWindow
						}
					: null,
			integratedLufs: loud ? integrated : null,
			levels: {
				windowSeconds: windowSteps * STEP_SECONDS,
				lufs: this.meter.levels(windowSteps)
			},
			quietBelowLufs,
			...quietRanges(steps, quietBelowLufs, range),
			beeps,
			intervals: beepIntervals(beeps.map((beep) => beep.timeSeconds)),
			events: this.events.finish(range.start, range.end, rhythm.confidence),
			speechLikely: this.voice.finish().speechLikely
		};
	}
}
