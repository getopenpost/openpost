import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { videoAgentRevision } from './video-revision.svelte';

function fakeMedia(id: string, keyframes: number[]): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: `${id}.mp4`,
		fileSize: 1_000_000,
		mimeType: 'video/mp4',
		duration: 120,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc1',
		bitrate: 5_000_000,
		keyframeTimestamps: keyframes,
		tags: ['video']
	};
}

describe('videoAgentRevision caching', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		mediaPool.clear();
	});

	it('caches media digests across repeated calls and only hashes changed media on upsert', async () => {
		const keyframes = Array.from({ length: 500 }, (_, i) => i * 2);
		for (let i = 0; i < 50; i++) {
			mediaPool.upsert(fakeMedia(`m-${i}`, keyframes), 'ready');
		}

		// Prime cache.
		const rev1 = await videoAgentRevision();
		const digestSpy = vi.spyOn(crypto.subtle, 'digest');

		// Repeated call with no mutations only hashes the small top-level envelope (1 digest).
		const rev2 = await videoAgentRevision();
		expect(rev2).toBe(rev1);
		expect(digestSpy).toHaveBeenCalledTimes(1);

		// Adding one media item hashes only that 1 new entry + media list + envelope (3 digests),
		// never re-hashing the 50 unchanged entries.
		digestSpy.mockClear();
		mediaPool.upsert(fakeMedia('m-50', keyframes), 'ready');
		const rev3 = await videoAgentRevision();
		expect(rev3).not.toBe(rev1);
		expect(digestSpy).toHaveBeenCalledTimes(3);

		// Renaming an existing entry invalidates its digest and changes the revision.
		mediaPool.upsert({ ...fakeMedia('m-0', keyframes), fileName: 'renamed.mp4' }, 'ready');
		const rev4 = await videoAgentRevision();
		expect(rev4).not.toBe(rev3);
	});
});
