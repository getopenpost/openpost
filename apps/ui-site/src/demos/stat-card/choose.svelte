<script lang="ts">
	import { StatCard } from '@openpost/ui/components/dither';

	const measures = [
		{ label: 'Views', value: '12.8K', delta: 18, trend: [3, 4, 6, 5, 8, 9], color: '--chart-5' },
		{ label: 'Replies', value: '97', delta: 6, trend: [4, 3, 5, 6, 5, 7], color: '--chart-1' },
		{ label: 'Followers', value: '4,250', delta: -2, trend: [9, 9, 8, 8, 7, 7], color: '--chart-4' }
	] as const;
	let chosen = $state<string>('Views');
</script>

<div class="grid gap-3 sm:grid-cols-3">
	{#each measures as measure (measure.label)}
		<StatCard
			{...measure}
			deltaText={`${measure.delta > 0 ? '+' : ''}${measure.delta}%`}
			pressed={chosen === measure.label}
			onclick={() => (chosen = measure.label)}
		/>
	{/each}
</div>
