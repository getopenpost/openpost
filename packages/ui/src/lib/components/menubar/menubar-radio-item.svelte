<script lang="ts">
	import { menuToggleItemClass, menuToggleIndicatorClass } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '../../utils.js';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		inset,
		children: childrenProp,
		...restProps
	}: WithoutChild<MenubarPrimitive.RadioItemProps> & {
		inset?: boolean;
	} = $props();
</script>

<MenubarPrimitive.RadioItem
	bind:ref
	data-slot="menubar-radio-item"
	data-inset={inset}
	class={cn(menuToggleItemClass, className)}
	{...restProps}
>
	{#snippet children({ checked })}
		<span
			class={menuToggleIndicatorClass}
			data-slot="menubar-radio-item-indicator"
		>
			{#if checked}
				<ThemeIcon role="check" />
			{/if}
		</span>
		{@render childrenProp?.({ checked })}
	{/snippet}
</MenubarPrimitive.RadioItem>
