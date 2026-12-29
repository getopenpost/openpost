import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxSendOperation } from './inbox-send-operation';

const storageData = new Map<string, string>();

function installMemorySessionStorage() {
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => storageData.get(key) ?? null,
		setItem: (key: string, value: string) => void storageData.set(key, String(value)),
		removeItem: (key: string) => void storageData.delete(key),
		clear: () => storageData.clear(),
		key: (index: number) => [...storageData.keys()][index] ?? null,
		get length() {
			return storageData.size;
		}
	});
}

describe('inboxSendOperation', () => {
	beforeEach(() => {
		storageData.clear();
		installMemorySessionStorage();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('reuses the same receipt id across retries until complete clears it', async () => {
		const first = await inboxSendOperation('actor-1', 'ws-1', 'conv-1', 'Hello world');
		const retry = await inboxSendOperation('actor-1', 'ws-1', 'conv-1', 'Hello world');
		expect(retry.id).toBe(first.id);
		expect(storageData.size).toBe(1);

		first.complete();
		expect(storageData.size).toBe(0);

		const afterComplete = await inboxSendOperation('actor-1', 'ws-1', 'conv-1', 'Hello world');
		expect(afterComplete.id).not.toBe(first.id);
		afterComplete.complete();
	});

	it('keeps retry dedupe working when sessionStorage throws SecurityError', async () => {
		const throwSecurityError = () => {
			throw new DOMException('The operation is insecure.', 'SecurityError');
		};
		vi.stubGlobal('sessionStorage', {
			getItem: throwSecurityError,
			setItem: throwSecurityError,
			removeItem: throwSecurityError,
			clear: throwSecurityError,
			key: throwSecurityError,
			length: 0
		});

		const first = await inboxSendOperation('actor-1', 'ws-1', 'conv-private', 'Private retry');
		const retry = await inboxSendOperation('actor-1', 'ws-1', 'conv-private', 'Private retry');
		expect(retry.id).toBe(first.id);
		expect(() => first.complete()).not.toThrow();

		const next = await inboxSendOperation('actor-1', 'ws-1', 'conv-private', 'Private retry');
		expect(next.id).not.toBe(first.id);
		next.complete();
	});

	it('bounds the in-memory pending map at 100 entries when storage is unavailable', async () => {
		vi.stubGlobal('sessionStorage', undefined);

		const ids = new Map<number, string>();
		for (let i = 0; i < 101; i += 1) {
			const op = await inboxSendOperation('actor-cap', 'ws-cap', 'conv-cap', `message-${i}`);
			ids.set(i, op.id);
		}

		// Entry 1 is still within the 100-entry window and retains its receipt id.
		const retained = await inboxSendOperation('actor-cap', 'ws-cap', 'conv-cap', 'message-1');
		expect(retained.id).toBe(ids.get(1));

		// Entry 0 was evicted once 100 newer entries arrived, so it gets a new id.
		const evicted = await inboxSendOperation('actor-cap', 'ws-cap', 'conv-cap', 'message-0');
		expect(evicted.id).not.toBe(ids.get(0));
	});
});
