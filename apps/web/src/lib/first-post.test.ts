import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('first post', () => {
	const values = new Map<string, string>();

	beforeEach(() => {
		values.clear();
		vi.resetModules();
		vi.stubGlobal('sessionStorage', {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value),
			removeItem: (key: string) => void values.delete(key)
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('is handed over once, and only to its own workspace', async () => {
		const { keepFirstPost, takeFirstPost } = await import('./first-post.ts');
		keepFirstPost('ws-a', '  We shipped.\n\nHere is how.  ');
		expect(takeFirstPost('ws-b')).toBe('');
		expect(takeFirstPost('ws-a')).toBe('We shipped.\n\nHere is how.');
		expect(takeFirstPost('ws-a')).toBe('');
	});

	it('survives a full page load, such as returning from checkout', async () => {
		(await import('./first-post.ts')).keepFirstPost('ws-a', 'We shipped.');
		vi.resetModules();
		expect((await import('./first-post.ts')).takeFirstPost('ws-a')).toBe('We shipped.');
	});

	it('is not lost when the browser blocks storage', async () => {
		vi.stubGlobal('sessionStorage', undefined);
		const { keepFirstPost, takeFirstPost } = await import('./first-post.ts');
		keepFirstPost('ws-a', 'We shipped.');
		expect(takeFirstPost('ws-a')).toBe('We shipped.');
	});
});
