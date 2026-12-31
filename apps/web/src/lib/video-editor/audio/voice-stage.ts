/**
 * The part of Enhance voice that listens to the recording: it repairs mouth clicks, lowers steady
 * room noise a little, softens the sharpest "s" sounds and evens out sentences.
 *
 * What comes out at a source sample depends only on the recording around it (about one second
 * back) and on the recording's `VoiceProfile`, never on where a clip starts. Pieces of a cut
 * recording therefore keep one room sound and one level across every cut, and preview and export
 * agree although they start at different samples.
 *
 * The room is never gated: a pause keeps the recording's own sound, a fixed amount quieter.
 */
import { ClickRepair, type RoomLevels } from './voice-clicks';
import { VoiceSpectrum, voiceFrameSize } from './voice-spectrum';

/** What is typical of a recording. Powers are per spectrum frame, see `VoiceSpectrum`. */
export interface VoiceProfile {
	/** Mean power of the room in each band, between words. */
	noise: readonly number[];
	/** Power of ordinary speech. */
	speech: number;
	/** Power only the sharpest tenth of the "s" sounds go over. */
	sibilance: number;
	/** The level clicks are measured against. */
	roomLevels: RoomLevels;
	/** How far the room lies under the voice in the recording, when both were heard. */
	roomBelowVoiceDb: number | null;
	/** Source seconds of a steady stretch without words, to play where a recording has no sound. */
	room?: { start: number; end: number };
}

/** Source seconds heard before a clip starts, so its first sample is treated like the rest. */
export const VOICE_WARMUP_SECONDS = 1;
/** Source seconds heard after a clip ends. */
export const VOICE_LOOKAHEAD_SECONDS = 0.09;

const LEVEL_SECONDS = 0.28;
const PEAK_RELEASE_SECONDS = 0.12;
const NOISE_RELEASE_SECONDS = 0.09;
/** Quieter than ordinary speech by this much is a breath or the room, which sets no level. */
const SPEECH_GATE_DB = 14;
/** Between words the voice counts as this much louder, so lifting it never lifts the room. */
const PAUSE_ABOVE_SPEECH_DB = 2;
const MAX_LIFT_DB = 5;
const MAX_CUT_DB = 8;

const db = (power: number) => 10 * Math.log10(power + 1e-20);

/** Frame gains for one recording. Fed frame by frame in source order. */
class VoiceGains {
	readonly bands: Float64Array;
	private readonly noiseFloor: number;
	private readonly noiseRelease: number;
	private readonly levelStep: number;
	private readonly peakRelease: number;
	private readonly evenness: number;
	private readonly speechDb: number;
	private readonly pauseDb: number;
	private readonly noise: Float64Array;
	private readonly noiseGains: Float64Array;
	private levelDb: number;
	private peakDb = 0;

	constructor(
		private readonly spectrum: VoiceSpectrum,
		private readonly profile: VoiceProfile,
		strength: number
	) {
		const frameSeconds = spectrum.hop / spectrum.sampleRate;
		this.bands = new Float64Array(spectrum.bandCount);
		this.noise = Float64Array.from(profile.noise);
		this.noiseFloor = 10 ** (-(5 + 9 * strength) / 20);
		this.noiseGains = new Float64Array(spectrum.bandCount).fill(this.noiseFloor);
		this.noiseRelease = 1 - Math.exp(-frameSeconds / NOISE_RELEASE_SECONDS);
		this.levelStep = 1 - Math.exp(-frameSeconds / LEVEL_SECONDS);
		this.peakRelease = 1 - Math.exp(-frameSeconds / PEAK_RELEASE_SECONDS);
		this.evenness = 0.25 + 0.5 * strength;
		this.speechDb = db(profile.speech);
		this.pauseDb = this.speechDb + PAUSE_ABOVE_SPEECH_DB;
		this.levelDb = this.pauseDb;
	}

	next(powers: Float64Array): Float64Array {
		const { spectrum, bands, noise, noiseGains, noiseFloor } = this;
		const levelDb = db(spectrum.loudness(powers));
		// Between words the level drifts to one place, so no frame remembers far back.
		const heard = levelDb > this.speechDb - SPEECH_GATE_DB ? levelDb : this.pauseDb;
		this.levelDb += (heard - this.levelDb) * this.levelStep;
		const lift = Math.max(
			-MAX_CUT_DB,
			Math.min(MAX_LIFT_DB, (this.speechDb - this.levelDb) * this.evenness)
		);
		// A syllable that still stands out is lowered at once and let go slowly.
		const over = Math.max(0, levelDb + lift - this.speechDb - 3) * this.evenness;
		this.peakDb = over > this.peakDb ? over : this.peakDb + (over - this.peakDb) * this.peakRelease;
		const gain = 10 ** ((lift - this.peakDb) / 20);

		const sharp = spectrum.sibilance(powers) * gain * gain;
		const soften = sharp > this.profile.sibilance ? (this.profile.sibilance / sharp) ** 0.3 : 1;

		for (let band = 0; band < bands.length; band++) {
			const clean = 1 - (6 * noise[band]!) / (powers[band]! + 1e-20);
			const target = clean > noiseFloor ? clean : noiseFloor;
			const before = noiseGains[band]!;
			noiseGains[band] =
				target > before
					? before + (target - before) * 0.7
					: before + (target - before) * this.noiseRelease;
			bands[band] =
				noiseGains[band]! * gain * (spectrum.isSibilant(band) ? Math.max(0.5, soften) : 1);
		}
		return bands;
	}
}

export interface VoiceStageRange {
	/** Source sample of the first one given to `process`; frames sit on a grid of the source. */
	inputStart: number;
	/** Source samples to give back. */
	outputStart: number;
	outputEnd: number;
}

/** Streams one clip. Output comes later than its input but keeps every sample in its place. */
export class VoiceStage {
	private readonly clicks: ClickRepair;
	private readonly spectrum: VoiceSpectrum;
	private readonly gains: VoiceGains;
	private position: number;

	constructor(
		channelCount: number,
		sampleRate: number,
		profile: VoiceProfile,
		strength: number,
		private readonly range: VoiceStageRange
	) {
		this.clicks = new ClickRepair(channelCount, sampleRate, profile.roomLevels);
		this.spectrum = new VoiceSpectrum(channelCount, sampleRate, range.inputStart);
		this.gains = new VoiceGains(this.spectrum, profile, strength);
		this.position = range.inputStart;
	}

	process(channels: readonly Float32Array[], isLast = false): Float32Array[] {
		const repaired = this.clicks.process(channels, isLast);
		const cleaned = this.spectrum.process(repaired, isLast, (powers) => this.gains.next(powers));
		const from = Math.max(0, this.range.outputStart - this.position);
		const to = Math.max(from, this.range.outputEnd - this.position);
		this.position += cleaned[0]!.length;
		return cleaned.map((channel) => channel.subarray(from, to));
	}
}

/** The source samples a clip needs around it, starting on the frame grid. */
export function voiceStageStart(outputStart: number, sampleRate: number): number {
	const hop = voiceFrameSize(sampleRate) / 2;
	const warm = outputStart - VOICE_WARMUP_SECONDS * sampleRate;
	return Math.max(0, Math.floor(warm / hop) * hop);
}
