import { flushSync } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import InlineNotice from '#lib/components/inline-notice.svelte';
import { OnDemand, type OnDemandOptions } from './on-demand.svelte.ts';

const part = { default: InlineNotice };
let stop: (() => void) | undefined;
afterEach(() => {
	stop?.();
	stop = undefined;
	vi.useRealTimers();
});

function setup(load: () => Promise<typeof part>, closes: boolean, options?: OnDemandOptions) {
	const state = $state({ open: false });
	let demand!: OnDemand<typeof InlineNotice>;
	stop = $effect.root(() => {
		demand = new OnDemand(
			load,
			() => state.open,
			closes ? () => (state.open = false) : undefined,
			options
		);
	});
	const open = () => {
		state.open = true;
		flushSync();
	};
	return { state, demand, open };
}

it('stays idle until opened by default', async () => {
	vi.useFakeTimers();
	const load = vi.fn(async () => part);
	const { demand, open } = setup(load, true);
	await vi.advanceTimersByTimeAsync(15_000);
	expect(load).not.toHaveBeenCalled();
	expect(demand.component).toBeNull();
	open();
	await vi.waitFor(() => expect(demand.component).toBe(InlineNotice));
	expect(load).toHaveBeenCalledTimes(1);
});

it('loads ahead of time when preload() is called and retries cleanly if preload fails', async () => {
	const load = vi.fn(async () => part).mockRejectedValueOnce(new TypeError('offline'));
	const { state, demand, open } = setup(load, true);
	demand.preload();
	await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
	expect(demand.component).toBeNull();
	expect(demand.failed).toBe(false);
	expect(state.open).toBe(false);

	demand.preload();
	await vi.waitFor(() => expect(demand.component).toBe(InlineNotice));
	expect(load).toHaveBeenCalledTimes(2);
	open();
	expect(load).toHaveBeenCalledTimes(2);
});

it('prefetches when quiet only when opted in', async () => {
	vi.useFakeTimers();
	const load = vi.fn(async () => part);
	const { demand } = setup(load, true, { prefetch: true });
	await vi.advanceTimersByTimeAsync(2999);
	expect(load).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(10_001);
	await vi.waitFor(() => expect(demand.component).toBe(InlineNotice));
	expect(load).toHaveBeenCalledTimes(1);
});

it('closes what could not download, and tries again the next time it is opened', async () => {
	const load = vi.fn(async () => part).mockRejectedValueOnce(new TypeError('offline'));
	const { state, demand, open } = setup(load, true);
	open();
	await vi.waitFor(() => expect(state.open).toBe(false));
	expect(demand.component).toBeNull();
	open();
	await vi.waitFor(() => expect(demand.component).toBe(InlineNotice));
	expect(state.open).toBe(true);
	expect(load).toHaveBeenCalledTimes(2);
});

it('says when a part that cannot be closed did not arrive', async () => {
	const { demand, open } = setup(() => Promise.reject(new TypeError('offline')), false);
	open();
	await vi.waitFor(() => expect(demand.failed).toBe(true));
});
