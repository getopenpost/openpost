<script lang="ts">
	import { Tabs as TabsPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import { glide, segments } from '../../motion.js';

	let { ref = $bindable(null), class: className, ...restProps }: TabsPrimitive.ListProps = $props();
</script>

<!-- Tab presentation is decided by the active theme recipe
	([data-theme-tabs] on the theme scope), never by callers. -->
<TabsPrimitive.List
	bind:ref
	data-slot="tabs-list"
	class={cn(
		'segments group/tabs-list inline-flex w-fit max-w-full items-center justify-center-safe rounded-lg bg-navigation-hover p-[3px] text-muted-foreground group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col group-data-horizontal/tabs:h-8 group-data-horizontal/tabs:overflow-x-auto group-data-horizontal/tabs:[scrollbar-width:none] [@media(pointer:coarse)]:group-data-horizontal/tabs:h-auto [@media(pointer:coarse)]:group-data-horizontal/tabs:min-h-11',
		className
	)}
	{...restProps}
	{@attach glide({ within: '[data-theme-tabs="underline"]' })}
	{@attach segments}
/>
