export function resampleTo16kHz(samples: Float32Array, sourceSampleRate: number): Float32Array {
	const targetSampleRate = 16_000;
	if (samples.length === 0 || sourceSampleRate === targetSampleRate) {
		return samples.slice();
	}

	const ratio = sourceSampleRate / targetSampleRate;
	const targetLength = Math.max(1, Math.round(samples.length / ratio));
	const resampled = new Float32Array(targetLength);

	for (let i = 0; i < targetLength; i++) {
		const sourceIndex = i * ratio;
		const leftIndex = Math.floor(sourceIndex);
		const rightIndex = Math.min(leftIndex + 1, samples.length - 1);
		const mix = sourceIndex - leftIndex;
		const left = samples[leftIndex] ?? 0;
		const right = samples[rightIndex] ?? left;
		resampled[i] = left + (right - left) * mix;
	}

	return resampled;
}
