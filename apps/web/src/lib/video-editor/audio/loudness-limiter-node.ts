/**
 * Preview loudness stage for one clip: normalization gain, then the shared
 * true-peak limiter in an AudioWorklet. Until the worklet loads (or where
 * AudioWorklet is unavailable) only the gain applies.
 */
import { dbToGain } from './loudness';
import { LOUDNESS_LIMITER_PROCESSOR_NAME } from './loudness-limiter-shared';
import workletModuleUrl from './loudness-limiter.worklet.ts?worker&url';

const pendingLoads = new WeakMap<BaseAudioContext, Promise<boolean>>();

function ensureLimiterWorklet(context: BaseAudioContext): Promise<boolean> {
	if (!('AudioWorkletNode' in globalThis) || !context.audioWorklet) {
		return Promise.resolve(false);
	}
	const pending = pendingLoads.get(context);
	if (pending) return pending;
	const load = context.audioWorklet
		.addModule(workletModuleUrl)
		.then(() => true)
		.catch(() => {
			pendingLoads.delete(context);
			return false;
		});
	pendingLoads.set(context, load);
	return load;
}

export interface PreviewLoudnessStage {
	input: GainNode;
	output: GainNode;
	setGainDb(gainDb: number): void;
	dispose(): void;
}

export function createPreviewLoudnessStage(
	context: AudioContext,
	gainDb: number,
	ceilingDb: number
): PreviewLoudnessStage {
	const input = context.createGain();
	const output = context.createGain();
	input.gain.value = dbToGain(gainDb);
	input.connect(output);
	let limiter: AudioWorkletNode | null = null;
	let disposed = false;
	void ensureLimiterWorklet(context).then((ready) => {
		if (!ready || disposed) return;
		limiter = new AudioWorkletNode(context, LOUDNESS_LIMITER_PROCESSOR_NAME, {
			numberOfInputs: 1,
			numberOfOutputs: 1,
			outputChannelCount: [2],
			processorOptions: { ceilingDb }
		});
		input.disconnect();
		input.connect(limiter);
		limiter.connect(output);
	});
	return {
		input,
		output,
		setGainDb(next) {
			input.gain.setTargetAtTime(dbToGain(next), context.currentTime, 0.02);
		},
		dispose() {
			disposed = true;
			input.disconnect();
			limiter?.disconnect();
			output.disconnect();
		}
	};
}
