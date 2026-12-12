<script lang="ts">
	// Use SegmentedControl for alternate views of the same data.
	import type { ComponentProps } from 'svelte';
	import { Root as TabsRoot } from '@openpost/ui/components/tabs';
	import { cn } from '#lib/utils.ts';

	let {
		value = $bindable(),
		class: className = '',
		...rest
	}: ComponentProps<typeof TabsRoot> = $props();
</script>

<TabsRoot bind:value class={cn('min-w-0', className)} data-editor-tabs {...rest} />
