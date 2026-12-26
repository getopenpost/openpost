<script lang="ts">
	import { Tabs as TabsPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: TabsPrimitive.TriggerProps = $props();
</script>

<TabsPrimitive.Trigger
	bind:ref
	data-slot="tabs-trigger"
	data-cuelume-toggle="toggle"
	class={cn(
		"relative inline-flex h-[calc(100%-1px)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-3 py-0.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-[background-color,border-color,color] [transition-duration:var(--theme-duration-fast)] group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start group-data-vertical/tabs:py-[calc(--spacing(1.25))] hover:bg-foreground/[0.08] hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground disabled:opacity-50 has-data-[icon=inline-end]:pe-1 has-data-[icon=inline-start]:ps-1 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
		'data-active:border-foreground/25 data-active:bg-card dark:data-active:bg-foreground/[0.14] dark:data-active:hover:bg-foreground/[0.14] data-active:font-semibold data-active:text-foreground data-active:shadow-sm data-active:hover:bg-card',
		'after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-[orientation=horizontal]/tabs:after:inset-x-0 group-data-[orientation=horizontal]/tabs:after:bottom-0 group-data-[orientation=horizontal]/tabs:after:h-0.5 group-data-[orientation=vertical]/tabs:after:inset-y-0 group-data-[orientation=vertical]/tabs:after:-end-1 group-data-[orientation=vertical]/tabs:after:w-0.5',
		className
	)}
	{...restProps}
/>
