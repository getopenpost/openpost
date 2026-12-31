import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayerHistoryUpdates, staysOnPage } from './back-to-close.svelte';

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

describe('staysOnPage', () => {
	const back = (steps: number) => ({ type: 'popstate', shallow: true, delta: -steps });

	it('keeps the page when it only takes a new address', () => {
		expect(staysOnPage({ type: 'goto', shallow: true }, 0)).toBe(true);
		expect(staysOnPage({ type: 'goto', shallow: false }, 0)).toBe(false);
	});

	it('keeps the page while Back only drops the entries of its own layers', () => {
		expect(staysOnPage(back(1), 2)).toBe(true);
		expect(staysOnPage(back(2), 2)).toBe(true);
	});

	it('leaves the page when Back goes past its layers, even to a shallow entry', () => {
		expect(staysOnPage(back(2), 1)).toBe(false);
		expect(staysOnPage(back(1), 0)).toBe(false);
	});

	it('does not take Forward, a link or a real load for a closing layer', () => {
		expect(staysOnPage({ type: 'popstate', shallow: true, delta: 1 }, 1)).toBe(false);
		expect(staysOnPage({ type: 'link', shallow: false }, 1)).toBe(false);
		expect(staysOnPage({ type: 'popstate', shallow: false, delta: -1 }, 1)).toBe(false);
	});
});
