<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';

	const posts = [
		{ title: 'Print sale opens Friday', time: 'Fri, 9:00' },
		{ title: 'Studio tour in 40 seconds', time: 'Today, 8:30', failed: true }
	];
</script>

<div class="w-full max-w-md divide-y divide-border">
	{#each posts as { title, time, failed } (title)}
		<div class="flex items-center gap-3 py-3 text-sm">
			<span class="truncate font-medium">{title}</span>
			{#if failed}<Badge tone="destructive">Failed</Badge>{/if}
			<span class="ms-auto shrink-0 text-muted-foreground">{time}</span>
		</div>
	{/each}
</div>
