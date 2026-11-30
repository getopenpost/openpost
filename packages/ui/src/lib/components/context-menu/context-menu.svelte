<script lang="ts">
	import { closeOnStoppedOutsidePress } from '../stopped-outside-press.svelte.js';
	import { documentDirection } from '../menu-styles.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';

	let {
		open = $bindable(false),
		dir = documentDirection(),
		...restProps
	}: ContextMenuPrimitive.RootProps = $props();

	closeOnStoppedOutsidePress(
		() => open,
		() => {
			open = false;
			restProps.onOpenChange?.(false);
		}
	);
</script>

<ContextMenuPrimitive.Root bind:open {dir} {...restProps} />
