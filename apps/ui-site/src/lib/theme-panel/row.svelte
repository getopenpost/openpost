<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A setting: its name at the start, its control at the end. */
	let { label, note, children }: { label: string; note?: string; children: Snippet } = $props();
</script>

<div class="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-0.5">
	<span class="text-sm">{label}</span>
	<div class="flex max-w-full flex-wrap items-center gap-1.5">{@render children()}</div>
</div>
{#if note}<p class="-mt-0.5 text-xs text-muted-foreground" role="status">{note}</p>{/if}
