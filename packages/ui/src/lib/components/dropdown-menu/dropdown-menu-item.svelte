<script lang="ts">
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import MenuItemRow, { type MenuItemRowProps } from '../menu-item-row.svelte';

	let { ref = $bindable(null), class: className, ...restProps }: MenuItemRowProps = $props();
</script>

<MenuItemRow
	item={DropdownMenuPrimitive.Item}
	bind:ref
	data-slot="dropdown-menu-item"
	data-cuelume-toggle="select"
	class={cn('group/dropdown-menu-item', className)}
	{...restProps}
/>
