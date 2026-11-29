<script lang="ts">
	import { menuToggleItemClass, menuToggleIndicatorClass } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { Snippet } from 'svelte';

	let {
		ref = $bindable(null),
		checked = $bindable(false),
		indeterminate = $bindable(false),
		class: className,
		children: childrenProp,
		...restProps
	}: WithoutChildrenOrChild<DropdownMenuPrimitive.CheckboxItemProps> & {
		children?: Snippet;
	} = $props();
</script>

<DropdownMenuPrimitive.CheckboxItem
	bind:ref
	bind:checked
	bind:indeterminate
	data-slot="dropdown-menu-checkbox-item"
	data-cuelume-toggle="toggle"
	class={cn(menuToggleItemClass, className)}
	{...restProps}
>
	{#snippet children({ checked, indeterminate })}
		<span
			class={menuToggleIndicatorClass}
			data-slot="dropdown-menu-checkbox-item-indicator"
		>
			{#if indeterminate}
				<ThemeIcon role="remove" />
			{:else if checked}
				<ThemeIcon role="check" />
			{/if}
		</span>
		{@render childrenProp?.()}
	{/snippet}
</DropdownMenuPrimitive.CheckboxItem>
