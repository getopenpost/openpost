<script lang="ts">
	import { closeOnStoppedOutsidePress } from '../stopped-outside-press.svelte.js';
	import { setLayerContext } from '../layer-context.js';
	import { documentDirection } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';

	let {
		open = $bindable(false),
		dir = documentDirection(),
		...restProps
	}: DropdownMenuPrimitive.RootProps = $props();

	setLayerContext(() => open);
	closeOnStoppedOutsidePress(
		() => open,
		() => {
			open = false;
			restProps.onOpenChange?.(false);
		}
	);
</script>

<DropdownMenuPrimitive.Root bind:open {dir} {...restProps} />
