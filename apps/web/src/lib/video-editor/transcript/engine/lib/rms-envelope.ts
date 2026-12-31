import {
	applySilenceTiming,
	detectSilentRanges,
	type AudioSilenceRange
} from '@openpost/editor-shared/audio';
import { subtractSourceRanges } from '../../source-transcript-model';
import { quietRanges, soundLevels } from '../../sound-levels';

const LEVEL_WINDOW_MS = 20;

/**
 * Collects a 20 ms max-RMS envelope across audio channels in a single streaming pass so
 * transcription does not have to decode the whole recording a second time to detect pauses
 * and compute speech coverage.
 */
export class RmsEnvelopeCollector {
	private readonly levels: number[] = [];
	private sampleRate = 0;
	private windowSamples = 0;
	private channelCount = 0;
	private channelPower: Float64Array = new Float64Array(0);
	private filledInWindow = 0;
	private totalSamples = 0;

	/** Feed decoded planar channel buffers for contiguous audio (including zero-filled holes). */
	pushChannels(channels: readonly Float32Array[], sampleRate: number, frameCount?: number): void {
		const count = frameCount ?? channels[0]?.length ?? 0;
		if (count <= 0 || channels.length === 0 || !(sampleRate > 0)) return;
		if (this.sampleRate === 0) {
			this.sampleRate = sampleRate;
			this.windowSamples = Math.max(1, Math.round((sampleRate * LEVEL_WINDOW_MS) / 1000));
			this.channelCount = channels.length;
			this.channelPower = new Float64Array(this.channelCount);
		} else if (channels.length > this.channelCount) {
			const next = new Float64Array(channels.length);
			next.set(this.channelPower);
			this.channelPower = next;
			this.channelCount = channels.length;
		}

		let offset = 0;
		while (offset < count) {
			const take = Math.min(count - offset, this.windowSamples - this.filledInWindow);
			const end = offset + take;
			for (let ch = 0; ch < channels.length; ch += 1) {
				const data = channels[ch]!;
				let sum = this.channelPower[ch] ?? 0;
				for (let i = offset; i < end; i += 1) {
					const s = data[i] ?? 0;
					sum += s * s;
				}
				this.channelPower[ch] = sum;
			}
			this.filledInWindow += take;
			this.totalSamples += take;
			offset = end;
			if (this.filledInWindow >= this.windowSamples) {
				this.emitWindow();
			}
		}
	}

	/** Advance the envelope across a silent hole without allocating audio buffers. */
	pushSilence(sampleCount: number, sampleRate: number): void {
		if (sampleCount <= 0 || !(sampleRate > 0)) return;
		if (this.sampleRate === 0) {
			this.sampleRate = sampleRate;
			this.windowSamples = Math.max(1, Math.round((sampleRate * LEVEL_WINDOW_MS) / 1000));
			this.channelCount = 1;
			this.channelPower = new Float64Array(1);
		}
		let remaining = sampleCount;
		while (remaining > 0) {
			const take = Math.min(remaining, this.windowSamples - this.filledInWindow);
			this.filledInWindow += take;
			this.totalSamples += take;
			remaining -= take;
			if (this.filledInWindow >= this.windowSamples) {
				this.emitWindow();
			}
		}
	}

	/**
	 * Finalize the envelope and return quiet ranges in source seconds, matching
	 * `analyzeAudioBlob(..., { mode: 'signal', autoThresholds: true, minSilenceMs: 400, ... })`.
	 */
	quietRanges(startOffsetSeconds = 0, durationSeconds?: number): AudioSilenceRange[] {
		if (this.filledInWindow > 0) {
			this.emitWindow();
		}
		if (this.levels.length === 0 || this.sampleRate <= 0) return [];
		const duration = durationSeconds ?? this.totalSamples / this.sampleRate;
		if (!(duration > 0)) return [];
		const envelope = Float32Array.from(this.levels);
		const raw = detectSilentRanges(
			{
				duration,
				length: envelope.length,
				sampleRate: 1000 / LEVEL_WINDOW_MS,
				numberOfChannels: 1,
				getChannelData: () => envelope
			},
			{
				autoThresholds: true,
				minSilenceMs: 1,
				minAudioMs: 80,
				paddingStartMs: 0,
				paddingEndMs: 0,
				smoothingMs: 50,
				windowMs: LEVEL_WINDOW_MS
			}
		)
			.map((range) => ({ start: range.start, end: Math.min(duration, range.end) }))
			.filter((range) => range.end > range.start);
		const timed = applySilenceTiming(raw, {
			minSilenceMs: 400,
			minAudioMs: 80,
			paddingStartMs: 0,
			paddingEndMs: 0
		});
		if (startOffsetSeconds === 0) return timed;
		return timed.map((range) => ({
			start: range.start + startOffsetSeconds,
			end: range.end + startOffsetSeconds
		}));
	}

	/** Every stretch with a voice in it, also between short rests, in source seconds. */
	sounds(startOffsetSeconds = 0): AudioSilenceRange[] {
		if (this.filledInWindow > 0) this.emitWindow();
		const step = LEVEL_WINDOW_MS / 1000;
		const at = (seconds: number) => seconds + startOffsetSeconds;
		const quiet = quietRanges(soundLevels(Float32Array.from(this.levels), step));
		return subtractSourceRanges(
			[{ start: at(0), end: at(this.levels.length * step) }],
			quiet.map(({ start, end }) => ({ start: at(start), end: at(end) }))
		);
	}

	private emitWindow(): void {
		const denom = Math.max(1, this.filledInWindow);
		let maxRms = 0;
		for (let ch = 0; ch < this.channelCount; ch += 1) {
			const rms = Math.sqrt((this.channelPower[ch] ?? 0) / denom);
			if (rms > maxRms) maxRms = rms;
			this.channelPower[ch] = 0;
		}
		this.levels.push(maxRms);
		this.filledInWindow = 0;
	}
}
