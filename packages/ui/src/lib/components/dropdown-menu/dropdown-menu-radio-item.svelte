<script lang="ts">
	import { menuToggleItemClass, menuToggleIndicatorClass } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn, type WithoutChild } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		children: childrenProp,
		...restProps
	}: WithoutChild<DropdownMenuPrimitive.RadioItemProps> = $props();
</script>

<DropdownMenuPrimitive.RadioItem
	bind:ref
	data-slot="dropdown-menu-radio-item"
	data-cuelume-toggle="toggle"
	class={cn(menuToggleItemClass, className)}
	{...restProps}
>
	{#snippet children({ checked })}
		<span
			class={menuToggleIndicatorClass}
			data-slot="dropdown-menu-radio-item-indicator"
		>
			{#if checked}
				<ThemeIcon role="check" />
			{/if}
		</span>
		{@render childrenProp?.({ checked })}
	{/snippet}
</DropdownMenuPrimitive.RadioItem>
