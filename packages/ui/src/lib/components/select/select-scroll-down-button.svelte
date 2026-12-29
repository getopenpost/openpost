<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: WithoutChildrenOrChild<SelectPrimitive.ScrollDownButtonProps> = $props();
</script>

<SelectPrimitive.ScrollDownButton
	bind:ref
	data-slot="select-scroll-down-button"
	class={cn(
		"bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [@media(pointer:coarse)]:min-h-11 [&_svg:not([class*='size-'])]:size-3.5",
		className
	)}
	{...restProps}
>
	<ThemeIcon role="chevron-down" />
</SelectPrimitive.ScrollDownButton>
