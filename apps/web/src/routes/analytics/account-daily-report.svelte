<script lang="ts">
	import { StatCard, type ChartContext } from '@openpost/ui/components/dither';
	import { measureColor, type NetworkChart } from '#lib/analytics-chart.ts';
	import { analyticsMetricLabel } from '#lib/analytics-metric-label.ts';
	import type { components } from '#lib/api/types.js';
	import AnalyticsPerformanceChart from '#lib/components/analytics-performance-chart.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { formatCount } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { dailySeries, dailyReading } from './account-daily-report.ts';
	import { navigateMetricTabs } from './metric-tabs.ts';

	let {
		report,
		permissionRequired
	}: {
		report: components['schemas']['AccountDailyReport'];
		permissionRequired: boolean;
	} = $props();

	let selected = $state('');
	const palette = [
		measureColor.visibility,
		measureColor.engagement,
		measureColor.followers,
		'var(--chart-4)',
		'var(--chart-5)'
	];
	const cards = $derived(
		dailySeries(report).map(({ metric, bars }, index) => {
			return {
				metric,
				label: analyticsMetricLabel(metric.key),
				color: palette[index % palette.length]!,
				bars,
				latest: bars.findLast((bar) => bar.values.length > 0),
				trend: bars.flatMap((bar) => bar.values)
			};
		})
	);
	const active = $derived(cards.find((card) => card.metric.key === selected) ?? cards[0]);
	const networks = $derived<NetworkChart>({
		series: active ? [{ platform: report.platform, label: active.label, color: active.color }] : [],
		bars: active?.bars ?? []
	});

	let scrubbed = $state<number | null>(null);
	let pinnedDate = $state('');
	const rangeKey = $derived(
		`${report.account_id}:${report.days[0]?.date ?? ''}:${report.days.at(-1)?.date ?? ''}:${report.days.length}`
	);
	$effect(() => {
		void rangeKey;
		scrubbed = null;
		pinnedDate = '';
	});
	const pinned = $derived(report.days.findIndex((day) => day.date === pinnedDate));
	const index = $derived(scrubbed ?? pinned);
	const reading = $derived(active?.bars[index] ?? active?.latest);
	// Dither needs room for its axis and one distinct bar per day.
	const plotWidth = $derived(report.days.length * 6 + 72);
	let width = $state(0);
	let scroller = $state<HTMLDivElement>();
	let keyboard = false;

	function onscrub(next: number | null) {
		scrubbed = next;
		if (keyboard && next !== null && scroller && scroller.scrollWidth > width) {
			const x = ((next + 0.5) * scroller.scrollWidth) / report.days.length;
			if (x < scroller.scrollLeft + 60 || x > scroller.scrollLeft + width - 60)
				scroller.scrollLeft = x - width / 2;
		}
	}
	function pin() {
		if (scrubbed !== null)
			pinnedDate = scrubbed === pinned ? '' : (report.days[scrubbed]?.date ?? '');
	}
	function onkeydown(event: KeyboardEvent) {
		keyboard = true;
		if (event.key === 'Escape') pinnedDate = '';
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			pin();
		}
	}
</script>

{#snippet snapshot()}
	{#if report.current_followers != null}
		<p class="text-sm text-muted-foreground">
			{report.platform === 'youtube'
				? m.analytics_current_subscribers()
				: m.analytics_current_followers()}
			<span class="ms-1 font-medium text-foreground tabular-nums"
				>{formatCount(report.current_followers)}</span
			>
		</p>
	{/if}
{/snippet}

{#snippet marker({ xAt, plot }: ChartContext)}
	{#if pinned >= 0 && scrubbed === null}
		<line x1={xAt(pinned)} x2={xAt(pinned)} y1={plot.top} y2={plot.bottom} stroke="currentColor" />
	{/if}
{/snippet}

{#if active && report.days.length}
	<div class="metrics" role="tablist" aria-label={m.analytics_chart_metric_label()}>
		{#each cards as card (card.metric.key)}
			{@const day = card.bars[index] ?? card.latest}
			<StatCard
				label={card.label}
				value={dailyReading(card.metric, day?.values[0], true)}
				caption={day?.label ?? m.analytics_not_reported()}
				trend={card.trend}
				color={card.color}
				onclick={() => (selected = card.metric.key)}
				tab={{
					id: 'analytics-tab-' + card.metric.key,
					'aria-controls': 'analytics-chart',
					'aria-selected': active === card,
					tabindex: active === card ? 0 : -1,
					onkeydown: navigateMetricTabs
				}}
			/>
		{/each}
	</div>
	<div id="analytics-chart" role="tabpanel" aria-labelledby="analytics-tab-{active.metric.key}">
		<div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
			<div class="flex flex-wrap items-baseline gap-x-2">
				<SectionHeading>{active.label}</SectionHeading>
				<p class="text-sm text-muted-foreground" data-testid="analytics-readout">
					<span class="font-medium text-foreground tabular-nums"
						>{dailyReading(active.metric, reading?.values[0])}</span
					>
					{reading?.label ?? ''}
				</p>
			</div>
			{@render snapshot()}
		</div>
		<!-- The chart owns focus and scrubbing. Keep each day wide enough to inspect, even on a phone. -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="mt-3 overflow-x-auto p-0.5"
			class:scrollable={plotWidth > width}
			dir="ltr"
			data-testid="analytics-performance-chart"
			bind:this={scroller}
			bind:clientWidth={width}
			onpointermovecapture={() => (keyboard = false)}
			onpointerdowncapture={() => (keyboard = false)}
			onkeydowncapture={onkeydown}
			onpointerup={(event) => {
				// A touch leaves the plot before the synthetic click clears its day.
				if (event.button === 0) pin();
			}}
		>
			{#key rangeKey}
				<div
					style:min-width="{plotWidth}px"
					{@attach (node) => {
						node.parentElement!.scrollLeft = node.scrollWidth;
					}}
				>
					<AnalyticsPerformanceChart
						{networks}
						label={active.label}
						formatValue={(value) => dailyReading(active.metric, value, true)}
						detail={(bar) => ({ values: [dailyReading(active.metric, bar.values[0])] })}
						height={width < 640 ? 210 : 280}
						overlay={marker}
						{onscrub}
					/>
				</div>
			{/key}
		</div>
	</div>
{:else}
	{@render snapshot()}
	<p class="py-8 text-center text-sm text-muted-foreground">
		{#if permissionRequired}
			{m.analytics_daily_permission()}
			<a href="/settings?tab=accounts" class="text-foreground underline underline-offset-2"
				>{m.common_manage_accounts()}</a
			>
		{:else}
			{m.analytics_daily_empty()}
		{/if}
	</p>
{/if}

<style>
	.metrics {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(8.875rem, 1fr);
		gap: 0.5rem;
		overflow-x: auto;
		scroll-snap-type: inline proximity;
		padding: 0.25rem;
		scroll-padding: 0.25rem;
	}
	.metrics :global(.stat-card) {
		scroll-snap-align: start;
	}
	.metrics :global(.stat-label > span) {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.metrics :global(.stat-label) {
		font-size: 0.8125rem;
	}
	@media (prefers-reduced-motion: reduce) {
		.metrics :global(.stat-card) {
			transition: none;
		}
	}
	.scrollable :global(.cartesian-root) {
		touch-action: auto;
	}
</style>
