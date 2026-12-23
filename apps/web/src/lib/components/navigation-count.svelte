<!-- The number on a bottom bar icon. The link around it says the same in words. -->
<script lang="ts">
	import { formatUnreadBadge } from '#lib/query/inbox.ts';

	let { count }: { count: number } = $props();
</script>

{#if count > 0}
	<span
		class="absolute start-3 -top-1.5 min-w-4 rounded-full bg-primary px-1 py-0.5 text-center text-[10px] leading-3 font-semibold text-primary-foreground tabular-nums ring-2 ring-background"
		aria-hidden="true">{formatUnreadBadge(count)}</span
	>
{/if}
