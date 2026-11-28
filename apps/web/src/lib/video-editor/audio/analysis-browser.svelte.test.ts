import '../../../routes/layout.css';
import { describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import { analyzeAudioBlob } from '@openpost/editor-shared/audio';

describe('source audio cleanup', () => {
	it('runs signal analysis in the production worker and cancels outstanding work', async () => {
		const audio = createFloat32WavBlob([new Float32Array(48000)], 16000);
		expect(await analyzeAudioBlob(audio, { mode: 'signal', paddingMs: 0 })).toEqual([
			{ start: 0, end: 3 }
		]);
		const controller = new AbortController();
		const job = analyzeAudioBlob(audio, {
			mode: 'speech',
			audioTrackIndices: [0],
			signal: controller.signal
		});
		controller.abort();
		await expect(job).rejects.toMatchObject({ name: 'AbortError' });
	});
});
