<script lang="ts">
	import type { Component } from 'svelte';
	import ThemeImage from '../ThemeImage.svelte';

	/** Sample data only: two weeks of daily views, shaped like a typical account. */
	const sample = [
		{ day: 'Aug 7', views: 182 },
		{ day: 'Aug 8', views: 240 },
		{ day: 'Aug 9', views: 205 },
		{ day: 'Aug 10', views: 318 },
		{ day: 'Aug 11', views: 296 },
		{ day: 'Aug 12', views: 760 },
		{ day: 'Aug 13', views: 512 },
		{ day: 'Aug 14', views: 388 },
		{ day: 'Aug 15', views: 341 },
		{ day: 'Aug 16', views: 274 },
		{ day: 'Aug 17', views: 302 },
		{ day: 'Aug 18', views: 426 },
		{ day: 'Aug 19', views: 398 },
		{ day: 'Aug 20', views: 471 }
	];

	let box: HTMLDivElement | undefined = $state();
	let Chart: Component<any> | undefined = $state();
	let chartHeight = $state(0);

	$effect(() => {
		if (!box || typeof IntersectionObserver === 'undefined') return;
		// The chart draws itself in. Visitors who prefer reduced motion keep the product screenshot.
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		let cancelled = false;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				import('@openpost/ui/components/dither').then((module) => {
					if (!cancelled) Chart = module.BarChart;
				});
			},
			{ rootMargin: '400px 0px' }
		);
		observer.observe(box);
		return () => {
			cancelled = true;
			observer.disconnect();
		};
	});
</script>

<div class="chart-box" class:live={Chart} bind:this={box}>
	<ThemeImage
		lightSrc="/assets/screenshots/analytics-detail-light.webp"
		darkSrc="/assets/screenshots/analytics-detail-dark.webp"
		lightSrcset="/assets/screenshots/analytics-detail-light-768.webp 768w, /assets/screenshots/analytics-detail-light-1536.webp 1536w, /assets/screenshots/analytics-detail-light.webp 2188w"
		darkSrcset="/assets/screenshots/analytics-detail-dark-768.webp 768w, /assets/screenshots/analytics-detail-dark-1536.webp 1536w, /assets/screenshots/analytics-detail-dark.webp 2188w"
		sizes="(max-width: 760px) calc(100vw - 64px), 50vw"
		alt="Daily views chart in OpenPost analytics"
		width={2188}
		height={656}
		loading="lazy"
	/>
	{#if Chart}
		<div class="chart" bind:clientHeight={chartHeight}>
			{#if chartHeight > 0}
				<Chart
					data={sample}
					x="day"
					series={[{ label: 'Views', value: 'views' }]}
					height={chartHeight}
					highlight="max"
					animate
					ariaLabel="Daily views, sample data"
				/>
			{/if}
		</div>
		<span class="caption">Sample data</span>
	{/if}
</div>

<style>
	.chart-box {
		position: relative;
		width: 100%;
		aspect-ratio: 2188 / 656;
		min-height: 220px;
		border-radius: 8px;
		background: var(--card);
	}
	.chart-box :global(picture img) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
		border-radius: 8px;
	}
	.chart-box.live :global(picture img) {
		display: none;
	}
	.chart {
		position: absolute;
		inset: 28px 16px 12px;
	}
	.caption {
		position: absolute;
		top: 8px;
		right: 14px;
		font-size: 11px;
		color: var(--muted-foreground);
	}
</style>
