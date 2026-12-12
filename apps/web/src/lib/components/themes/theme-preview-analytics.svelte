<script lang="ts">
	import { BarChart, StatCard } from '@openpost/ui/components/dither';
	import type { FillVariant } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemePreviewCopy } from './theme-preview-copy.js';

	/** The Analytics page on sample data, drawn with the app's own stat cards and chart. */
	interface Props {
		copy: ThemePreviewCopy;
		/** Dithered or flat, from the previewed theme rather than the editor's own theme. */
		fill: FillVariant;
		locale: string;
	}

	let { copy, fill, locale }: Props = $props();
	const analytics = $derived(copy.analytics);
	const rows = $derived(
		analytics.days.map((day, index) => ({ day, values: analytics.visibility[index] ?? [] }))
	);
	type Row = (typeof rows)[number];
	const [firstSeries, ...otherSeries] = $derived(
		analytics.networks.map((label, index) => ({
			label,
			value: (row: Row) => row.values[index] ?? 0,
			color: `--chart-${index + 1}`
		}))
	);
</script>

<main data-slot="page-container" data-theme-content class="preview-analytics">
	<div data-slot="page-header" data-theme-header class="flex flex-wrap items-center gap-2">
		<ThemeIcon role="analytics" class="size-5 text-primary" />
		<h3 data-theme-type="title" class="me-auto">{analytics.title}</h3>
		<Button size="sm" variant="outline" class="gap-1.5">
			{analytics.accounts}
			<ThemeIcon role="chevron-down" class="size-3.5" />
		</Button>
		<Button size="sm" variant="outline" class="preview-analytics-range gap-1.5">
			<ThemeIcon role="calendar" class="size-3.5" />
			{analytics.range}
		</Button>
	</div>
	<div>
		<p data-theme-type="body">{analytics.summary}</p>
		<p data-theme-type="metadata" class="mt-0.5 text-muted-foreground">{analytics.details}</p>
	</div>
	<div class="preview-analytics-metrics grid grid-cols-3 gap-3">
		{#each analytics.metrics as metric, index (metric.label)}
			<StatCard
				label={metric.label}
				value={metric.value}
				delta={metric.delta}
				deltaText={metric.deltaText}
				deltaLabel={metric.delta === undefined ? undefined : analytics.thisPeriod}
				trend={metric.trend}
				color={`--chart-${index + 1}`}
				{fill}
				pressed={index === 0}
				class={index === 2 ? 'preview-analytics-third' : ''}
			/>
		{/each}
	</div>
	<section
		data-slot="card"
		class="rounded-[var(--theme-radius-lg,var(--radius))] border border-border bg-card p-3 shadow-[var(--theme-shadow-card,none)]"
	>
		<p data-theme-type="label">{analytics.metrics[0]?.label}</p>
		<BarChart
			data={rows}
			x="day"
			series={[firstSeries!, ...otherSeries]}
			layout="stacked"
			height={120}
			{fill}
			legend
			tooltip={false}
			interactive={false}
			{locale}
			ariaLabel={analytics.metrics[0]?.label}
			class="mt-2"
		/>
	</section>
</main>

<style>
	@container (max-width: 34rem) {
		.preview-analytics-metrics {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}

		.preview-analytics-metrics :global(.preview-analytics-third),
		:global(.preview-analytics-range) {
			display: none;
		}
	}
</style>
