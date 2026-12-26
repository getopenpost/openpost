<script lang="ts">
	import { BarChart } from '@openpost/ui/components/dither';

	const months = [
		{ month: 'Jul', images: 14, videos: 4 },
		{ month: 'Aug', images: 11, videos: 7 },
		{ month: 'Sep', images: 16, videos: 9 },
		{ month: 'Oct', images: 13, videos: 12 }
	];
</script>

<div class="grid gap-8 sm:grid-cols-2">
	{#each ['grouped', 'stacked'] as const as layout (layout)}
		<BarChart
			data={months}
			x="month"
			{layout}
			highlight="none"
			series={[
				{ label: 'Images', value: 'images', color: '--chart-2' },
				{ label: 'Videos', value: 'videos', color: '--chart-4' }
			]}
			ariaLabel="Posts by format, {layout}"
		/>
	{/each}
</div>
