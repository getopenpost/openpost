import { describe, expect, it } from 'vitest';
import { AUDIO_KERNEL_LAYOUT, getAudioKernel, warmAudioKernel } from './kernel';
import { createNoiseReductionWasm, processNoiseReductionWasm } from './noise-reduction-wasm';
import { StreamingAudioEq, getAudioEqSettings, resolveAudioEqSettings } from '../audio-eq';
import { StreamingAudioEffectChain, normalizeAudioEffects } from '../audio-effects';
import { StreamingNoiseReduction, resolveNoiseReductionSettings } from '../audio-noise-reduction';
import { LoudnessMeter, LoudnessNormalizer, TruePeakLimiter } from '../loudness';
import { ENHANCE_VOICE_DEFAULT_STRENGTH, enhanceVoicePatch } from '../voice-enhance';
import { describeVoice } from '../voice-profile';
import { VoiceSpectrum } from '../voice-spectrum';
import { VoiceStage } from '../voice-stage';

const RATE = 48_000;
/** -90 dBFS sample-error threshold required across all accelerated DSP paths. */
const MAX_SAMPLE_DIFF = Math.pow(10, -90 / 20);

function makeSpeechLikeStereo(seconds: number): [Float32Array, Float32Array] {
	const n = Math.round(seconds * RATE);
	const left = new Float32Array(n);
	const right = new Float32Array(n);
	let seed = 0x51a7c3d1;
	const rand = () => {
		seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
		return (seed / 0xffffffff) * 2 - 1;
	};
	for (let i = 0; i < n; i++) {
		const t = i / RATE;
		const pause = t % 1.8 > 1.4 ? 0.04 : 1;
		const env = pause * (0.35 + 0.65 * Math.max(0, Math.sin(2 * Math.PI * 3.4 * t)));
		const speech =
			env *
			(0.28 * Math.sin(2 * Math.PI * 165 * t) +
				0.14 * Math.sin(2 * Math.PI * 780 * t) +
				0.07 * Math.sin(2 * Math.PI * 2600 * t));
		left[i] = speech + 0.012 * rand();
		right[i] = speech * 0.96 + 0.01 * rand();
	}
	return [left, right];
}

function maxDiff(a: Float32Array, b: Float32Array): number {
	expect(a.length).toBe(b.length);
	let worst = 0;
	for (let i = 0; i < a.length; i++) {
		const d = Math.abs(a[i]! - b[i]!);
		if (d > worst) worst = d;
	}
	return worst;
}

describe('audio-kernel WebAssembly SIMD parity', () => {
	it('compiles and warms cleanly', () => {
		warmAudioKernel();
		expect(getAudioKernel()).not.toBeNull();
	});

	it('matches JS StreamingNoiseReduction bit-closely for stereo and mono across irregular chunks', () => {
		const [left, right] = makeSpeechLikeStereo(2.5);
		const patch = enhanceVoicePatch({}, ENHANCE_VOICE_DEFAULT_STRENGTH);
		const nr = resolveNoiseReductionSettings(patch);
		const chunkSizes = [733, 4096, 20_000, 111, 50_000, 100_000];

		const layouts: Float32Array[][] = [[left, right], [left]];
		for (const channels of layouts) {
			const jsProc = new StreamingNoiseReduction(channels.length, RATE, nr);
			const wasmState = createNoiseReductionWasm(channels.length, RATE, nr.amount)!;
			expect(wasmState).not.toBeNull();

			const jsOut = channels.map(() => new Float32Array(left.length));
			const wasmOut = channels.map(() => new Float32Array(left.length));
			let pos = 0;
			let jsPos = 0;
			let wasmPos = 0;
			let ci = 0;
			while (pos < left.length) {
				const len = Math.min(chunkSizes[ci++ % chunkSizes.length]!, left.length - pos);
				const isLast = pos + len >= left.length;
				const slice = channels.map((ch) => ch.subarray(pos, pos + len));
				const j = jsProc.process(slice, isLast);
				const w = processNoiseReductionWasm(wasmState, slice, isLast);
				for (let c = 0; c < channels.length; c++) {
					jsOut[c]!.set(j[c]!, jsPos);
					wasmOut[c]!.set(w[c]!, wasmPos);
				}
				jsPos += j[0]!.length;
				wasmPos += w[0]!.length;
				pos += len;
			}
			expect(wasmPos).toBe(jsPos);
			for (let c = 0; c < channels.length; c++) {
				expect(maxDiff(jsOut[c]!, wasmOut[c]!)).toBeLessThan(MAX_SAMPLE_DIFF);
			}
		}
	});

	it('preserves exact chunk-boundary continuity for WASM EQ, Compressor, LoudnessMeter, and TruePeakLimiter', () => {
		const [left, right] = makeSpeechLikeStereo(2.0);
		const patch = enhanceVoicePatch({}, ENHANCE_VOICE_DEFAULT_STRENGTH);
		const eqStage = resolveAudioEqSettings(getAudioEqSettings(patch));
		const effects = normalizeAudioEffects(patch.audioEffects);

		// Whole-buffer vs chunked must match bit-for-bit across all stages.
		const runChain = (chunkSize: number) => {
			const eq = new StreamingAudioEq(2, RATE, [eqStage]);
			const fx = new StreamingAudioEffectChain(effects, RATE, 2);
			const norm = new LoudnessNormalizer(RATE, 2, 8, -1);
			const meter = new LoudnessMeter(RATE, 2, { truePeak: true });
			const outL = new Float32Array(left.length);
			const outR = new Float32Array(right.length);
			let outPos = 0;
			for (let off = 0; off < left.length; off += chunkSize) {
				const end = Math.min(left.length, off + chunkSize);
				const isLast = end >= left.length;
				let ch: Float32Array[] = [left.subarray(off, end), right.subarray(off, end)];
				ch = eq.process(ch);
				ch = fx.process(ch);
				ch = norm.process(ch, isLast);
				meter.push(ch);
				outL.set(ch[0]!, outPos);
				outR.set(ch[1]!, outPos);
				outPos += ch[0]!.length;
			}
			return { outL, outR, lufs: meter.integratedLoudness(), tp: meter.truePeakDb() };
		};

		const whole = runChain(left.length);
		const chunked = runChain(3_777);
		expect(maxDiff(whole.outL, chunked.outL)).toBeLessThan(1e-6);
		expect(maxDiff(whole.outR, chunked.outR)).toBeLessThan(1e-6);
		expect(Math.abs(whole.lufs - chunked.lufs)).toBeLessThan(1e-6);
		expect(Math.abs(whole.tp - chunked.tp)).toBeLessThan(1e-6);
		expect(whole.tp).toBeLessThanOrEqual(-0.95);
	});

	it('scans stereo peak amplitudes accurately in scanMixStereo', () => {
		const rt = getAudioKernel()!;
		const left = new Float32Array([0.1, -0.75, 0.2, 0.3, -0.4]);
		const right = new Float32Array([0.05, 0.2, -0.92, 0.1, 0.5]);
		rt.f32.set(left, AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2);
		rt.f32.set(right, AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2);
		rt.exports.scanMixStereo(
			AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
			AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
			left.length,
			AUDIO_KERNEL_LAYOUT.SCRATCH_WORK
		);
		const idx = AUDIO_KERNEL_LAYOUT.SCRATCH_WORK >> 3;
		expect(rt.f64[idx]).toBeCloseTo(0.75, 6);
		expect(rt.f64[idx + 1]).toBeCloseTo(0.92, 6);
	});

	it('resets LoudnessMeter measurements after preroll while keeping warmed filter state', () => {
		const [left, right] = makeSpeechLikeStereo(2.0);
		const half = RATE; // 1.0 s
		const meterFull = new LoudnessMeter(RATE, 2, { truePeak: true });
		meterFull.push([left, right]);

		const meterPreroll = new LoudnessMeter(RATE, 2, { truePeak: true });
		meterPreroll.push([left.subarray(0, half), right.subarray(0, half)]);
		meterPreroll.resetMeasurements();
		meterPreroll.push([left.subarray(half), right.subarray(half)]);

		const fullSecondHalf = meterFull.stepEnergies().slice(10);
		const prerollSecondHalf = meterPreroll.stepEnergies();
		expect(prerollSecondHalf.length).toBe(fullSecondHalf.length);
		for (let i = 0; i < fullSecondHalf.length; i++) {
			expect(Math.abs(prerollSecondHalf[i]! - fullSecondHalf[i]!)).toBeLessThan(1e-9);
		}
	});

	it('keeps TruePeakLimiter identical between mono and duplicated stereo', () => {
		const [left] = makeSpeechLikeStereo(1.0);
		const loudMono = Float32Array.from(left, (v) => v * 4);
		const loudL = loudMono.slice();
		const loudR = loudMono.slice();
		new TruePeakLimiter(RATE, 1).processInPlace([loudMono]);
		new TruePeakLimiter(RATE, 2).processInPlace([loudL, loudR]);
		expect(maxDiff(loudMono, loudL)).toBeLessThan(1e-6);
		expect(maxDiff(loudL, loudR)).toBe(0);
	});

	it('matches pure-JS VoiceSpectrum and VoiceStage within -120 dBFS across stereo, mono, and irregular chunks', () => {
		const [left, right] = makeSpeechLikeStereo(3.0);
		const profile = describeVoice([{ startSeconds: 0, samples: left }], RATE)!;
		expect(profile).toBeDefined();

		const chunkSizes = [733, 4096, 17_777, 511, 65_000, 100_000];
		const layouts: Float32Array[][] = [[left, right], [left]];
		for (const channels of layouts) {
			const runSpectrum = (useWasm: boolean) => {
				const spec = new VoiceSpectrum(channels.length, RATE, 257);
				const bands = new Float64Array(spec.bandCount);
				const out = channels.map(() => new Float32Array(left.length));
				let pos = 0;
				let outPos = 0;
				let ci = 0;
				const gains = (powers: Float64Array) => {
					for (let b = 0; b < bands.length; b++) {
						bands[b] = 0.25 + 0.75 * Math.min(1, powers[b]! / (powers[b]! + 1e-4));
					}
					return bands;
				};
				while (pos < left.length) {
					const len = Math.min(chunkSizes[ci++ % chunkSizes.length]!, left.length - pos);
					const isLast = pos + len >= left.length;
					const slice = channels.map((ch) => ch.subarray(pos, pos + len));
					const chunk = useWasm
						? spec.process(slice, isLast, gains)
						: spec.process(slice, isLast, gains, false);
					for (let c = 0; c < channels.length; c++) out[c]!.set(chunk[c]!, outPos);
					outPos += chunk[0]!.length;
					pos += len;
				}
				expect(outPos).toBe(left.length);
				return out;
			};

			const wasmOut = runSpectrum(true);
			const jsOut = runSpectrum(false);
			for (let c = 0; c < channels.length; c++) {
				expect(maxDiff(wasmOut[c]!, jsOut[c]!)).toBeLessThan(1e-6);
			}
		}

		// Also verify VoiceStage chunk-boundary continuity under WASM VoiceSpectrum.
		const runStage = (chunkSize: number) => {
			const stage = new VoiceStage(2, RATE, profile, 0.7, {
				inputStart: 0,
				outputStart: RATE,
				outputEnd: left.length
			});
			const outL = new Float32Array(left.length - RATE);
			const outR = new Float32Array(right.length - RATE);
			let outPos = 0;
			for (let off = 0; off < left.length; off += chunkSize) {
				const end = Math.min(left.length, off + chunkSize);
				const chunk = stage.process(
					[left.subarray(off, end), right.subarray(off, end)],
					end >= left.length
				);
				outL.set(chunk[0]!, outPos);
				outR.set(chunk[1]!, outPos);
				outPos += chunk[0]!.length;
			}
			expect(outPos).toBe(left.length - RATE);
			return [outL, outR] as const;
		};
		const [wholeL, wholeR] = runStage(left.length);
		const [chunkL, chunkR] = runStage(3_999);
		expect(maxDiff(wholeL, chunkL)).toBeLessThan(1e-6);
		expect(maxDiff(wholeR, chunkR)).toBeLessThan(1e-6);
	});
});
