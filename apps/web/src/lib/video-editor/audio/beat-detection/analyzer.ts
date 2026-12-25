import {
	DEFAULT_BEAT_CONFIG,
	type Beat,
	type BeatAnalysisResult,
	type BeatDetectionConfig,
	type TempoSegment
} from './types';
import { mixAudioBufferCooperative } from '../channel-mix';
import { detectMusicSections } from './sections';
import { estimateTempo, type TempoEstimate } from './tempo';

function abortIfNeeded(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Beat detection cancelled', 'AbortError');
}

async function yieldToMain(signal?: AbortSignal): Promise<void> {
	abortIfNeeded(signal);
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	abortIfNeeded(signal);
}

function rmsWindow(samples: Float32Array, start: number, size: number): number {
	let sum = 0;
	const end = Math.min(samples.length, start + size);
	for (let i = start; i < end; i++) {
		const v = samples[i] ?? 0;
		sum += v * v;
	}
	const count = end - start;
	return count > 0 ? Math.sqrt(sum / count) : 0;
}

const SMOOTHING_RADIUS = 2;

/** Lowest value in the `span` entries before `index`. */
function minBefore(values: Float32Array, index: number, span: number): number {
	let low = values[index] ?? 0;
	for (let j = Math.max(0, index - span); j < index; j++) low = Math.min(low, values[j] ?? 0);
	return low;
}

function smoothArray(input: Float32Array, radius: number): Float32Array {
	const out = new Float32Array(input.length);
	for (let i = 0; i < input.length; i++) {
		const start = Math.max(0, i - radius);
		const end = Math.min(input.length, i + radius + 1);
		let sum = 0;
		for (let j = start; j < end; j++) sum += input[j] ?? 0;
		out[i] = sum / (end - start);
		if (out[i] !== out[i]) out[i] = 0;
	}
	return out;
}

function median(values: Float32Array): number {
	if (values.length === 0) return 0;
	const copy = Array.from(values).sort((a, b) => a - b);
	const mid = Math.floor(copy.length / 2);
	if (copy.length % 2 === 0) return ((copy[mid - 1] ?? 0) + (copy[mid] ?? 0)) / 2;
	return copy[mid] ?? 0;
}

function mean(values: Float32Array): number {
	if (values.length === 0) return 0;
	let s = 0;
	for (let i = 0; i < values.length; i++) s += values[i] ?? 0;
	return s / values.length;
}

export class BeatAnalyzer {
	private readonly config: BeatDetectionConfig;

	constructor(config: Partial<BeatDetectionConfig> = {}) {
		this.config = { ...DEFAULT_BEAT_CONFIG, ...config };
	}

	async analyzeChannelData(
		samples: Float32Array,
		sampleRate: number,
		duration: number,
		signal?: AbortSignal
	): Promise<BeatAnalysisResult> {
		abortIfNeeded(signal);
		const onsets = await this.detectOnsets(samples, sampleRate, signal);
		abortIfNeeded(signal);
		const sections = detectMusicSections(samples, sampleRate, duration);
		const globalTempo = onsets.length < 4 ? null : estimateTempo(samples, sampleRate, this.config);
		if (!globalTempo) {
			return {
				bpm: 0,
				confidence: 0,
				alternatives: [],
				beats: [],
				duration,
				downbeats: [],
				tempoSegments: [],
				sections
			};
		}

		const segmented = await this.detectTempoSegments(
			samples,
			sampleRate,
			duration,
			onsets,
			globalTempo,
			signal
		);
		if (segmented) {
			return {
				bpm: segmented.primaryBpm,
				confidence: segmented.confidence,
				alternatives: globalTempo.alternatives,
				beats: segmented.beats,
				duration,
				downbeats: segmented.downbeats,
				tempoSegments: segmented.segments,
				sections
			};
		}

		const beats = this.generateBeats(globalTempo.bpm, globalTempo.firstBeat, duration, onsets);
		const interval = 60 / globalTempo.bpm;
		const downbeatIndex = Math.round(
			(globalTempo.firstDownbeat - globalTempo.firstBeat) / interval
		);
		const downbeats = beats
			.filter((beat) => ((beat.index % 4) + 4) % 4 === ((downbeatIndex % 4) + 4) % 4)
			.map((b) => b.time);
		const { bpm, confidence, alternatives } = globalTempo;
		return {
			bpm,
			confidence,
			alternatives,
			beats,
			duration,
			downbeats,
			tempoSegments: [{ startSeconds: 0, endSeconds: duration, bpm, confidence }],
			sections
		};
	}

	/**
	 * Detect piecewise-constant tempo changes on longer tracks (>= 14 s).
	 * Returns null when a single global tempo fits just as well.
	 */
	private async detectTempoSegments(
		samples: Float32Array,
		sampleRate: number,
		duration: number,
		onsets: readonly number[],
		globalTempo: TempoEstimate,
		signal?: AbortSignal
	): Promise<{
		primaryBpm: number;
		confidence: number;
		beats: Beat[];
		downbeats: number[];
		segments: TempoSegment[];
	} | null> {
		const windowSec = 8;
		const hopSec = 4;
		if (duration < 14 || onsets.length < 10) return null;

		const windows: Array<{ start: number; end: number; tempo: TempoEstimate }> = [];
		for (let start = 0; start + windowSec <= duration + 0.5; start += hopSec) {
			abortIfNeeded(signal);
			const end = Math.min(duration, start + windowSec);
			if (end - start < 6) break;
			const slice = samples.subarray(
				Math.floor(start * sampleRate),
				Math.min(samples.length, Math.floor(end * sampleRate))
			);
			const tempo = estimateTempo(slice, sampleRate, this.config);
			if (tempo && tempo.confidence >= 0.25) {
				windows.push({ start, end, tempo });
			}
			await yieldToMain(signal);
		}
		if (windows.length < 3) return null;

		const sameTempo = (a: number, b: number) => {
			const ratio = a / b;
			return (
				Math.abs(ratio - 1) <= 0.045 ||
				Math.abs(ratio - 2) <= 0.045 ||
				Math.abs(ratio - 0.5) <= 0.045
			);
		};

		// Find transitions where local BPM shifts away from the current cluster.
		const roughSplits: number[] = [];
		let anchorBpm = windows[0]!.tempo.bpm;
		for (let i = 1; i < windows.length; i++) {
			const current = windows[i]!;
			if (sameTempo(current.tempo.bpm, anchorBpm)) continue;
			// Require either another agreeing window after it or strong confidence at the tail.
			const next = windows[i + 1];
			const confirmed = next
				? sameTempo(next.tempo.bpm, current.tempo.bpm)
				: current.tempo.confidence >= 0.45;
			if (!confirmed) continue;
			const prev = windows[i - 1]!;
			const searchStart = Math.max(prev.start + 1, current.start - 2);
			const searchEnd = Math.min(current.end - 1, prev.end + 2);
			const refinedSplit = findTempoSplitPoint(
				onsets,
				anchorBpm,
				current.tempo.bpm,
				searchStart,
				searchEnd
			);
			roughSplits.push(refinedSplit);
			anchorBpm = current.tempo.bpm;
		}
		if (roughSplits.length === 0) return null;

		const boundaries = [0, ...roughSplits, duration];
		const segments: TempoSegment[] = [];
		const allBeats: Beat[] = [];
		const allDownbeats: number[] = [];

		for (let segIdx = 0; segIdx < boundaries.length - 1; segIdx++) {
			const segStart = boundaries[segIdx]!;
			const segEnd = boundaries[segIdx + 1]!;
			if (segEnd - segStart < 3) continue;
			const slice = samples.subarray(
				Math.floor(segStart * sampleRate),
				Math.min(samples.length, Math.floor(segEnd * sampleRate))
			);
			const segTempo = estimateTempo(slice, sampleRate, this.config);
			if (!segTempo) continue;
			segments.push({
				startSeconds: Math.round(segStart * 100) / 100,
				endSeconds: Math.round(segEnd * 100) / 100,
				bpm: segTempo.bpm,
				confidence: segTempo.confidence
			});
			const localOnsets = onsets
				.filter((t) => t >= segStart - 0.05 && t <= segEnd + 0.05)
				.map((t) => t - segStart);
			const segBeats = this.generateBeats(
				segTempo.bpm,
				segTempo.firstBeat,
				segEnd - segStart,
				localOnsets
			);
			const interval = 60 / segTempo.bpm;
			const downbeatOffset =
				((Math.round((segTempo.firstDownbeat - segTempo.firstBeat) / interval) % 4) + 4) % 4;
			for (const beat of segBeats) {
				const absTime = Math.round((segStart + beat.time) * 1000) / 1000;
				const prevBeat = allBeats.at(-1);
				if (prevBeat && absTime - prevBeat.time < 0.12) continue;
				const index = allBeats.length;
				allBeats.push({ time: absTime, strength: beat.strength, index });
				if (beat.index % 4 === downbeatOffset) allDownbeats.push(absTime);
			}
		}

		if (segments.length < 2) return null;

		// Only adopt segmented beats if they align noticeably better with onsets than the single global tempo.
		const globalBeats = this.generateBeats(
			globalTempo.bpm,
			globalTempo.firstBeat,
			duration,
			onsets
		);
		const globalFit = onsetMatchRatio(globalBeats, onsets);
		const segmentedFit = onsetMatchRatio(allBeats, onsets);
		if (segmentedFit <= globalFit + 0.05) return null;

		const longest = [...segments].sort(
			(a, b) => b.endSeconds - b.startSeconds - (a.endSeconds - a.startSeconds)
		)[0]!;
		const avgConfidence =
			Math.round((segments.reduce((sum, seg) => sum + seg.confidence, 0) / segments.length) * 100) /
			100;
		return {
			primaryBpm: longest.bpm,
			confidence: avgConfidence,
			beats: allBeats,
			downbeats: allDownbeats,
			segments
		};
	}

	async analyzeAudioBuffer(buffer: AudioBuffer, signal?: AbortSignal): Promise<BeatAnalysisResult> {
		abortIfNeeded(signal);
		const copy = await mixAudioBufferCooperative(buffer, signal);
		return this.analyzeChannelData(copy, buffer.sampleRate, buffer.duration, signal);
	}

	async analyzeBlob(blob: Blob, signal?: AbortSignal): Promise<BeatAnalysisResult> {
		abortIfNeeded(signal);
		const arrayBuffer = await blob.arrayBuffer();
		abortIfNeeded(signal);
		const audioContext = new AudioContext();
		try {
			const decoded = await audioContext.decodeAudioData(arrayBuffer.slice(0));
			return this.analyzeAudioBuffer(decoded, signal);
		} finally {
			try {
				await audioContext.close();
			} catch {
				// ignore
			}
		}
	}

	private async detectOnsets(
		samples: Float32Array,
		sampleRate: number,
		signal?: AbortSignal
	): Promise<number[]> {
		const scale = sampleRate / 44_100;
		const windowSize = Math.max(256, Math.round(this.config.windowSize * scale));
		const hopSize = Math.max(64, Math.round(this.config.hopSize * scale));
		const { sensitivity } = this.config;
		if (samples.length < windowSize) return [];
		const numFrames = Math.floor((samples.length - windowSize) / hopSize);
		if (numFrames <= 0) return [];
		const energies = new Float32Array(numFrames);
		for (let i = 0; i < numFrames; i++) {
			energies[i] = rmsWindow(samples, i * hopSize, windowSize);
			if (i % 512 === 0) await yieldToMain(signal);
		}
		abortIfNeeded(signal);
		const smoothed = smoothArray(energies, SMOOTHING_RADIUS);
		const thresholds = await this.calculateAdaptiveThreshold(smoothed, sensitivity, signal);
		const minFramesBetweenOnsets = Math.floor((sampleRate / hopSize) * 0.1);
		// Overlapping windows and smoothing spread one attack over several frames,
		// so the rise is measured from the lowest energy across that span, not
		// from the previous frame (which is nearly level at the peak itself).
		const attackFrames = Math.ceil(windowSize / hopSize) + 2 * SMOOTHING_RADIUS;
		const onsets: number[] = [];
		let lastOnsetFrame = -minFramesBetweenOnsets * 2;
		for (let i = 1; i < smoothed.length - 1; i++) {
			const current = smoothed[i] ?? 0;
			const prev = smoothed[i - 1] ?? 0;
			const next = smoothed[i + 1] ?? 0;
			const localThreshold = thresholds[i] ?? 0;
			const isLocalMax = current > prev && current >= next;
			const isAboveThreshold = current > localThreshold;
			const hasRise = current - minBefore(smoothed, i, attackFrames) > localThreshold * 0.3;
			const notTooClose = i - lastOnsetFrame >= minFramesBetweenOnsets;
			if (isLocalMax && isAboveThreshold && hasRise && notTooClose) {
				onsets.push((i * hopSize) / sampleRate);
				lastOnsetFrame = i;
			}
		}
		return onsets;
	}

	private async calculateAdaptiveThreshold(
		energies: Float32Array,
		sensitivity: number,
		signal?: AbortSignal
	): Promise<number[]> {
		const window = 50;
		const thresholds: number[] = new Array(energies.length);
		for (let i = 0; i < energies.length; i++) {
			const start = Math.max(0, i - window);
			const end = Math.min(energies.length, i + window);
			const slice = energies.slice(start, end);
			const med = median(slice);
			const avg = mean(slice);
			const base = med + (avg - med) * (1 - sensitivity);
			thresholds[i] = base * (1.5 - sensitivity * 0.5);
			if (i % 256 === 0) await yieldToMain(signal);
		}
		return thresholds;
	}

	private generateBeats(
		bpm: number,
		firstBeat: number,
		duration: number,
		onsets: readonly number[]
	): Beat[] {
		const interval = 60 / bpm;
		const beats: Beat[] = [];
		for (let index = 0; ; index++) {
			const time = Math.round((firstBeat + index * interval) * 1000) / 1000;
			if (time >= duration - 1e-6) return beats;
			const nearest = this.findNearestOnset(time, onsets, interval * 0.3);
			beats.push({ time: nearest ?? time, strength: nearest !== null ? 1 : 0.5, index });
		}
	}

	private findNearestOnset(
		time: number,
		onsets: readonly number[],
		tolerance: number
	): number | null {
		let nearest: number | null = null;
		let minDist = tolerance;
		for (const o of onsets) {
			const d = Math.abs(o - time);
			if (d < minDist) {
				minDist = d;
				nearest = o;
			}
		}
		return nearest;
	}

	static mapBeatToFrame(timeSeconds: number, fps: number): number {
		return Math.max(0, Math.round(timeSeconds * fps));
	}
}

/** Find the time in `[start, end]` where consecutive onset gaps switch from `bpmA` to `bpmB`. */
function findTempoSplitPoint(
	onsets: readonly number[],
	bpmA: number,
	bpmB: number,
	start: number,
	end: number
): number {
	const periodA = 60 / bpmA;
	const periodB = 60 / bpmB;
	const relevant = onsets.filter((time) => time >= start - 4 && time <= end + 4);
	if (relevant.length < 4) return (start + end) / 2;

	let bestSplit = (start + end) / 2;
	let bestError = Number.POSITIVE_INFINITY;
	for (let split = start; split <= end; split += 0.25) {
		let error = 0;
		for (let i = 1; i < relevant.length; i++) {
			const mid = (relevant[i - 1]! + relevant[i]!) / 2;
			const gap = relevant[i]! - relevant[i - 1]!;
			const target = mid < split ? periodA : periodB;
			// Allow half/whole/double subdivisions when scoring inter-onset intervals.
			const multiples = [target, target * 0.5, target * 2];
			let minDiff = Number.POSITIVE_INFINITY;
			for (const mult of multiples) {
				const diff = Math.abs(gap - mult) / target;
				if (diff < minDiff) minDiff = diff;
			}
			error += Math.min(0.5, minDiff);
		}
		if (error < bestError) {
			bestError = error;
			bestSplit = split;
		}
	}
	return bestSplit;
}

/** Fraction of generated beats that land within 60 ms of a real onset. */
function onsetMatchRatio(beats: readonly Beat[], onsets: readonly number[]): number {
	if (beats.length === 0 || onsets.length === 0) return 0;
	let matched = 0;
	for (const beat of beats) {
		for (const onset of onsets) {
			if (Math.abs(onset - beat.time) <= 0.06) {
				matched++;
				break;
			}
		}
	}
	return matched / beats.length;
}
