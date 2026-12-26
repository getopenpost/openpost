<script lang="ts">
	import { BarChart } from '@openpost/ui/components/dither';

	const fills = ['gradient', 'dotted', 'hatched', 'solid'] as const;
	const data = [
		{ week: 'W1', posts: 3 },
		{ week: 'W2', posts: 5 },
		{ week: 'W3', posts: 4 },
		{ week: 'W4', posts: 7 }
	];
</script>

<div class="grid grid-cols-2 gap-6 sm:grid-cols-4">
	{#each fills as fill (fill)}
		<div class="grid gap-3 text-center text-sm text-muted-foreground">
			<BarChart
				{data}
				{fill}
				x="week"
				series={[{ label: 'Posts', value: 'posts', color: '--chart-2' }]}
				axes={false}
				highlight="none"
				height={96}
				ariaLabel="Posts by week, {fill} fill"
			/>
			<span class="capitalize">{fill}</span>
		</div>
	{/each}
</div>
