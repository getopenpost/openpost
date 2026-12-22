import {
	BEAT_MARKER_COLOR,
	DEFAULT_BEAT_CONFIG,
	DOWNBEAT_MARKER_COLOR,
	type Beat,
	type BeatAnalysisResult,
	type BeatDetectionConfig
} from './types';
import { mixAudioBufferCooperative } from '../channel-mix';
import { estimateTempo } from './tempo';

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
		const tempo = onsets.length < 4 ? null : estimateTempo(samples, sampleRate, this.config);
		if (!tempo)
			return { bpm: 0, confidence: 0, alternatives: [], beats: [], duration, downbeats: [] };
		const beats = this.generateBeats(tempo.bpm, tempo.firstBeat, duration, onsets);
		const interval = 60 / tempo.bpm;
		const downbeatIndex = Math.round((tempo.firstDownbeat - tempo.firstBeat) / interval);
		const downbeats = beats.filter((beat) => beat.index % 4 === downbeatIndex).map((b) => b.time);
		const { bpm, confidence, alternatives } = tempo;
		return { bpm, confidence, alternatives, beats, duration, downbeats };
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
		const { windowSize, hopSize, sensitivity } = this.config;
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
		onsets: number[]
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

	private findNearestOnset(time: number, onsets: number[], tolerance: number): number | null {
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
