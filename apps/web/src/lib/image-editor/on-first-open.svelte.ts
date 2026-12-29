import type { Component } from 'svelte';
import { OnDemand } from '#lib/on-demand.svelte.ts';

/** Start OnDemand only after the first open. Its idle prefetch would otherwise
 * download every editor tool together. Keep the instance for closing and retries. */
export function onFirstOpen<Part extends Component<any, any, any>>(
	load: () => Promise<{ default: Part }>,
	wanted: () => boolean,
	close: () => void
) {
	let activated = $state(false);
	let part = $state.raw<OnDemand<Part>>();
	$effect(() => {
		if (wanted()) activated = true;
	});
	$effect(() => {
		if (activated) part = new OnDemand(load, wanted, close);
	});
	return {
		get component() {
			return part?.component;
		}
	};
}
