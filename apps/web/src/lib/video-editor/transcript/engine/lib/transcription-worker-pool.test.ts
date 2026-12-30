import { afterEach, expect, it, vi } from 'vitest';
import {
	acquireTranscriptionWorker,
	disposeTranscriptionWorker,
	freeIdleTranscriptionWorkers,
	releaseTranscriptionWorker
} from './transcription-worker-pool';

const terminated: string[] = [];

class FakeWorker {
	constructor(private readonly url: URL) {}
	terminate() {
		terminated.push(this.url.pathname.split('/').at(-1)!);
	}
}

afterEach(() => {
	disposeTranscriptionWorker('whisper');
	disposeTranscriptionWorker('parakeet');
	terminated.length = 0;
	vi.unstubAllGlobals();
});

it('frees a speech model that waits for more work, and keeps one that is transcribing', () => {
	vi.stubGlobal('Worker', FakeWorker);
	acquireTranscriptionWorker('whisper');
	const idle = acquireTranscriptionWorker('parakeet');
	releaseTranscriptionWorker('parakeet');
	freeIdleTranscriptionWorkers();
	expect(terminated).toEqual(['parakeet.worker.ts']);
	expect(acquireTranscriptionWorker('parakeet')).not.toBe(idle);
});
