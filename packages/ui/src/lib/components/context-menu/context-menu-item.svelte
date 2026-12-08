<script lang="ts">
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import MenuItemRow, { type MenuItemRowProps } from '../menu-item-row.svelte';

	let { ref = $bindable(null), class: className, ...restProps }: MenuItemRowProps = $props();
</script>

<MenuItemRow
	item={ContextMenuPrimitive.Item}
	bind:ref
	data-slot="context-menu-item"
	data-cuelume-toggle="select"
	class={cn('group/context-menu-item', className)}
	{...restProps}
/>
