<script lang="ts">
	import { closeOnStoppedOutsidePress } from '../stopped-outside-press.svelte.js';
	import { Popover as PopoverPrimitive } from 'bits-ui';

	let { open = $bindable(false), ...restProps }: PopoverPrimitive.RootProps = $props();

	closeOnStoppedOutsidePress(
		() => open,
		() => {
			open = false;
			restProps.onOpenChange?.(false);
		}
	);
</script>

<PopoverPrimitive.Root bind:open {...restProps} />
