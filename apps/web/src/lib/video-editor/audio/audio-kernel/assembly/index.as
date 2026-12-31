/**
 * Audio DSP WebAssembly SIMD kernel.
 * See ../kernel.ts for the TypeScript runtime wrapper and memory layout.
 * Built by `bun run --cwd apps/web generate:audio-kernel`.
 */

export {
	noiseReductionInitTables,
	noiseReductionStereoHops,
	noiseReductionChannelHops,
	voiceSpectrumInitSineWindow,
	voiceSpectrumFrameFwd,
	voiceSpectrumFrameInv
} from './fft';
export {
	kWeightMeterStereo,
	kWeightMeterMono,
	truePeakMaxChannel,
	truePeakLimiterStereo,
	truePeakLimiterMono,
	scanMixStereo
} from './loudness';
export { eqProcessChannel, eqProcessStereo, compressorProcessChannel } from './filters';

/** Byte offset past all static compiler data; caller scratch must start at or above this. */
export function kernelDataEnd(): usize {
	return __heap_base;
}
