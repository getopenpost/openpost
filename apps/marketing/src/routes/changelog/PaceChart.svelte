<script lang="ts">
	import type { Component } from 'svelte';

	type Week = { week: string; releases: number; changes: number };
	let { weeks }: { weeks: Week[] } = $props();
	const peak = $derived(Math.max(1, ...weeks.map((item) => item.releases)));

	let box: HTMLDivElement | undefined = $state();
	let Chart: Component<any> | undefined = $state();
	let chartHeight = $state(0);

	$effect(() => {
		if (!box || typeof IntersectionObserver === 'undefined') return;
		let cancelled = false;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				import('@openpost/ui/components/dither').then((module) => {
					if (!cancelled) Chart = module.BarChart;
				});
			},
			{ rootMargin: '300px 0px' }
		);
		observer.observe(box);
		return () => {
			cancelled = true;
			observer.disconnect();
		};
	});
</script>

<figure class="pace-chart">
	<figcaption>Releases per week, last {weeks.length} weeks</figcaption>
	<div class="chart-box" bind:this={box} bind:clientHeight={chartHeight}>
		{#if Chart && chartHeight > 0}
			<Chart
				data={weeks}
				x="week"
				series={[{ label: 'Releases', value: 'releases' }]}
				height={chartHeight}
				highlight="last"
				animate
				ariaLabel={`Releases per week over the last ${weeks.length} weeks`}
			/>
		{:else}
			<!-- Server-rendered fallback: the same numbers as plain bars, replaced by the dithered chart. -->
			<ol class="fallback" aria-label={`Releases per week over the last ${weeks.length} weeks`}>
				{#each weeks as week (week.week)}
					<li style={`--share: ${week.releases / peak}`}>
						<span class="sr-only">Week of {week.week}: {week.releases} releases</span>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</figure>

<style>
	.pace-chart {
		margin: 0;
	}
	figcaption {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.chart-box {
		height: 10rem;
		margin-top: 0.75rem;
	}
	.fallback {
		display: flex;
		height: 100%;
		align-items: flex-end;
		gap: 4px;
		padding-bottom: 1.5rem;
	}
	.fallback li {
		flex: 1;
		height: calc(var(--share) * 100%);
		min-height: 2px;
		border-radius: 2px 2px 0 0;
		background: color-mix(in oklch, var(--primary) 35%, transparent);
	}
</style>
