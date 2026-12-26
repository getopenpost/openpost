<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';

	let {
		segments = [],
		live = false,
		class: className = '',
		children
	}: {
		segments?: string[];
		live?: boolean;
		class?: string;
		children?: Snippet;
	} = $props();
</script>

<footer
	role={live ? 'status' : 'contentinfo'}
	class={cn(
		'flex h-7 items-center gap-3 overflow-hidden border-t px-2 font-mono text-xs whitespace-nowrap tabular-nums',
		className
	)}
	data-editor-status-line
>
	{#if children}
		{@render children()}
	{:else}
		{#each segments as segment (segment)}
			<span class="truncate">{segment}</span>
		{/each}
	{/if}
</footer>
