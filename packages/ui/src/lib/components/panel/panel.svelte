<script lang="ts">
	import { Dialog as PanelPrimitive } from 'bits-ui';
	import { closeOnBack } from '../../back-to-close.svelte.js';
	import { setPanelContext } from './context.js';

	let {
		open = $bindable(false),
		onOpenChange,
		onBeforeClose,
		...restProps
	}: PanelPrimitive.RootProps & {
		/**
		 * Asked before Escape, an outside press, a drag or `Panel.Close` closes the panel. Return
		 * false to keep it open, or a promise to ask the user first. Setting `open` yourself, for
		 * example after a save, never asks.
		 */
		onBeforeClose?: () => boolean | Promise<boolean>;
	} = $props();

	let asking = false;

	function set(next: boolean) {
		open = next;
		onOpenChange?.(next);
	}

	async function closeWhenAllowed(answer: Promise<boolean>) {
		asking = true;
		try {
			if ((await answer) && open) set(false);
		} finally {
			asking = false;
		}
	}

	function change(next: boolean) {
		if (next || !onBeforeClose) return set(next);
		if (asking) return;
		const answer = onBeforeClose();
		if (typeof answer !== 'boolean') void closeWhenAllowed(answer);
		else if (answer) set(false);
	}

	setPanelContext({
		requestClose: () => {
			change(false);
			return !open;
		}
	});

	closeOnBack(() => open);
</script>

<PanelPrimitive.Root bind:open={() => open, change} {...restProps} />
