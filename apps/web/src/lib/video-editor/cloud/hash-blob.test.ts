import { describe, expect, it, vi } from 'vitest';
import { hashBlob, sha256Hex } from '@openpost/editor-shared/project-bundle';

describe('hashBlob fast path', () => {
	it('matches sha256Hex bit-for-bit using WebCrypto with zero slice overhead for <= 64 MiB blobs', async () => {
		const payload = new Uint8Array(1024 * 1024);
		for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff;
		const blob = new Blob([payload]);
		const sliceSpy = vi.spyOn(blob, 'slice');
		const chunks: number[] = [];

		const digest = await hashBlob(blob, (bytes) => chunks.push(bytes));
		expect(digest).toBe(sha256Hex(payload));
		expect(chunks).toEqual([payload.byteLength]);
		expect(sliceSpy).toHaveBeenCalledTimes(0);
	});
});
