<script lang="ts">
	/**
	 * The editors' one tab idiom: underline tabs on the shared Tabs primitive
	 * (bits-ui, keyboard and ARIA included), at editor density and in every
	 * theme recipe. Compose with List, Trigger and Content from
	 * `#lib/components/ui/tabs/index.ts`. Use SegmentedControl only for two or three views of
	 * the same data. The tab strip scrolls instead of clipping.
	 */
	import type { ComponentProps } from 'svelte';
	import { Root as TabsRoot } from '#lib/components/ui/tabs/index.ts';
	import { cn } from '#lib/utils.ts';

	let {
		value = $bindable(),
		class: className = '',
		...rest
	}: ComponentProps<typeof TabsRoot> = $props();
</script>

<TabsRoot bind:value class={cn('min-w-0', className)} data-editor-tabs {...rest} />
