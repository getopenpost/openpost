<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '../../utils.js';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		value,
		label,
		children: childrenProp,
		...restProps
	}: WithoutChild<SelectPrimitive.ItemProps> = $props();
</script>

<SelectPrimitive.Item
	bind:ref
	{value}
	{label}
	data-slot="select-item"
	data-cuelume-toggle="select"
	class={cn(
		"relative flex min-h-9 in-data-[density=editor]:min-h-7 [@media(pointer:coarse)]:min-h-11 w-full cursor-default items-center gap-2 rounded-lg px-3 py-1 pe-9 in-data-[density=editor]:ps-2 text-(length:--app-text-ui)/5 outline-hidden transition-colors duration-75 select-none focus:bg-primary/10 focus:text-foreground not-data-[variant=destructive]:focus:**:text-foreground data-highlighted:bg-primary/10 data-highlighted:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[state=checked]:font-medium [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
		className
	)}
	{...restProps}
>
	{#snippet children({ selected, highlighted })}
		<span class="absolute end-3 flex size-4 items-center justify-center text-primary">
			{#if selected}
				<ThemeIcon role="check" class="cn-select-item-indicator-icon" />
			{/if}
		</span>
		{#if childrenProp}
			{@render childrenProp({ selected, highlighted })}
		{:else}
			{label || value}
		{/if}
	{/snippet}
</SelectPrimitive.Item>
