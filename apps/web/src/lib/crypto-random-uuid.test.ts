import { afterEach, expect, test, vi } from 'vitest';
import { createUUID, installCryptoRandomUUID } from './crypto-random-uuid';

afterEach(() => vi.unstubAllGlobals());

test('generates recording and project UUIDs when only getRandomValues is available', () => {
	vi.stubGlobal('crypto', {
		getRandomValues: (bytes: Uint8Array) => bytes.fill(255)
	});

	expect(createUUID()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
	installCryptoRandomUUID();
	expect(crypto.randomUUID()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
});
