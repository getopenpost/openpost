<script lang="ts">
	import { Sparkline } from '@openpost/ui/components/dither';

	const accounts = [
		{ name: 'Bluesky', views: '5.1K', trend: [3, 4, 4, 6, 7, 9], color: '--chart-1' },
		{ name: 'Instagram', views: '6.2K', trend: [7, 6, 8, 7, 9, 8], color: '--chart-3' },
		{ name: 'LinkedIn', views: '1.5K', trend: [5, 4, 5, 3, 3, 2], color: '--chart-4' }
	] as const;
</script>

<div class="w-full max-w-xs divide-y divide-border text-sm">
	{#each accounts as { name, views, trend, color } (name)}
		<div class="grid grid-cols-[1fr_6rem_3rem] items-center gap-4 py-2.5">
			<span class="font-medium">{name}</span>
			<Sparkline data={trend} {color} label="{name} views, last six weeks" />
			<span class="text-end text-muted-foreground tabular-nums">{views}</span>
		</div>
	{/each}
</div>
