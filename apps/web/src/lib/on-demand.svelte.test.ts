import { flushSync } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import InlineNotice from '#lib/components/inline-notice.svelte';
import { OnDemand } from './on-demand.svelte.ts';

const part = { default: InlineNotice };
let stop: (() => void) | undefined;
afterEach(() => stop?.());

function setup(load: () => Promise<typeof part>, closes: boolean) {
	const state = $state({ open: false });
	let demand!: OnDemand<typeof InlineNotice>;
	stop = $effect.root(() => {
		demand = new OnDemand(load, () => state.open, closes ? () => (state.open = false) : undefined);
	});
	const open = () => {
		state.open = true;
		flushSync();
	};
	return { state, demand, open };
}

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
