import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LayerHistoryUpdates } from './back-to-close.svelte';

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it('serializes shallow pushes when more layers open before history settles', async () => {
	const write = Promise.withResolvers<boolean>();
	const push = vi.fn(() => write.promise);
	const updates = new LayerHistoryUpdates(push);
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	expect(push).toHaveBeenCalledOnce();
	write.resolve(true);
	await vi.advanceTimersByTimeAsync(80);
	expect(push).toHaveBeenCalledTimes(2);
	updates.dispose();
});

it('does not rearm the history timer if a pending push finishes after unmount', async () => {
	const write = Promise.withResolvers<boolean>();
	const push = vi.fn(() => write.promise);
	const updates = new LayerHistoryUpdates(push);
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	updates.dispose();
	write.resolve(true);
	await vi.advanceTimersByTimeAsync(160);
	expect(push).toHaveBeenCalledOnce();
});

it('does not retry a refused navigation until a new event', async () => {
	const push = vi.fn(async () => {
		throw new Error('navigation denied');
	});
	const updates = new LayerHistoryUpdates(push);
	updates.schedule();
	await vi.advanceTimersByTimeAsync(300);
	expect(push).toHaveBeenCalledOnce();
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	expect(push).toHaveBeenCalledTimes(2);
});

it('cancels a follow-up during page hide and accepts work after a restore', async () => {
	const write = Promise.withResolvers<boolean>();
	const push = vi.fn(() => write.promise);
	const updates = new LayerHistoryUpdates(push);
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	updates.cancel();
	write.resolve(true);
	await vi.advanceTimersByTimeAsync(80);
	expect(push).toHaveBeenCalledOnce();
	updates.schedule();
	await vi.advanceTimersByTimeAsync(80);
	expect(push).toHaveBeenCalledTimes(2);
	updates.dispose();
});
