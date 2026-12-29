import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePreview, LivePreviewError } from './live-preview.svelte';

function deferredRenderer() {
	const calls: {
		key: string;
		signal: AbortSignal;
		resolve: (value: string) => void;
		reject: (cause: unknown) => void;
	}[] = [];
	const render = (key: string, signal: AbortSignal) =>
		new Promise<string>((resolve, reject) => calls.push({ key, signal, resolve, reject }));
	return { calls, render };
}

describe('LivePreview', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('streams the newest input while one render is in flight', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render, {
			debounceMs: 0,
			minIntervalMs: 0
		});
		preview.request('a');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(1);
		preview.request('ab');
		preview.request('abc');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(1);
		calls[0].resolve('image a');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		expect(preview.current).toBe('image a');
		expect(preview.pending).toBe(true);
		expect(calls[1].key).toBe('abc');
		calls[1].resolve('image abc');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('image abc');
		expect(preview.pending).toBe(false);
		preview.dispose();
	});

	it('keeps an instant undo visible when a superseded request resolves late', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render, { cacheSize: 1 });
		preview.request('saved');
		await vi.runOnlyPendingTimersAsync();
		calls[0].resolve('original');
		await vi.runOnlyPendingTimersAsync();
		preview.request('edit');
		await vi.runOnlyPendingTimersAsync();
		preview.request('saved');
		calls[1].resolve('obsolete');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('original');
		expect(preview.pending).toBe(false);
		expect(calls).toHaveLength(2);
	});

	it('restarts invalidated media even under the same key and ignores the old completion', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render);
		preview.request('cover');
		await vi.runOnlyPendingTimersAsync();
		preview.invalidate();
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		expect(calls[0].signal.aborted).toBe(true);
		calls[0].resolve('old');
		await vi.runOnlyPendingTimersAsync();
		preview.request('cover');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		expect(preview.current).toBeNull();
		calls[1].resolve('new');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('new');
		preview.dispose();
		expect(preview.current).toBeNull();
	});

	it('settles an independent render abort and continues with any queued change', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render);
		preview.request('a');
		await vi.runOnlyPendingTimersAsync();
		preview.request('b');
		calls[0].reject(new DOMException('Stopped', 'AbortError'));
		await vi.runOnlyPendingTimersAsync();
		expect(calls.map((call) => call.key)).toEqual(['a', 'b']);
		calls[1].reject(new DOMException('Stopped', 'AbortError'));
		await vi.runOnlyPendingTimersAsync();
		expect(preview.pending).toBe(false);
		expect(preview.error).toBeNull();
	});

	it('reuses recent results without rendering again', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render, {
			debounceMs: 0,
			minIntervalMs: 0
		});
		preview.request('light');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(1);
		calls[0].resolve('light image');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('light image');
		preview.request('dark');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		calls[1].resolve('dark image');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('dark image');
		preview.request('light');
		expect(preview.current).toBe('light image');
		expect(preview.pending).toBe(false);
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		preview.dispose();
	});

	it('keeps the last image visible when a render fails', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render, {
			debounceMs: 0,
			minIntervalMs: 0
		});
		preview.request('fits');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(1);
		calls[0].resolve('fitting image');
		await vi.runOnlyPendingTimersAsync();
		expect(preview.current).toBe('fitting image');
		preview.request('overflows');
		await vi.runOnlyPendingTimersAsync();
		expect(calls).toHaveLength(2);
		calls[1].reject(new LivePreviewError('This content does not fit', 422));
		await vi.runOnlyPendingTimersAsync();
		expect(preview.error?.status).toBe(422);
		expect(preview.current).toBe('fitting image');
		expect(preview.pending).toBe(false);
		preview.dispose();
	});

	it('waits for a saved result before the first render and can cancel', async () => {
		const { calls, render } = deferredRenderer();
		const preview = new LivePreview(render, { initialDelayMs: 50 });
		preview.request('saved');
		preview.cancel();
		await vi.advanceTimersByTimeAsync(50);
		expect(calls).toHaveLength(0);
		expect(preview.pending).toBe(false);
		preview.request('edited');
		await vi.advanceTimersByTimeAsync(49);
		expect(calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(1);
		expect(calls[0].key).toBe('edited');
		preview.dispose();
	});
});
