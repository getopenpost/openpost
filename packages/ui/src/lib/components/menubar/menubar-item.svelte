<script lang="ts">
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import MenuItemRow, { type MenuItemRowProps } from '../menu-item-row.svelte';

	let { ref = $bindable(null), class: className, ...restProps }: MenuItemRowProps = $props();
</script>

<MenuItemRow
	item={MenubarPrimitive.Item}
	bind:ref
	data-slot="menubar-item"
	class={cn('group/menubar-item', className)}
	{...restProps}
/>
