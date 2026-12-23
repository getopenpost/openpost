<script lang="ts">
	import { AreaChart, BarChart, type ChartContext } from '@openpost/ui/components/dither';
	import type { Snippet } from 'svelte';
	import type { DailyValue, NetworkBar, NetworkChart } from '#lib/analytics-chart.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	let {
		days,
		networks,
		label,
		color,
		formatValue,
		height = 200,
		interactive = true,
		overlay,
		onscrub
	}: {
		days: DailyValue[];
		/** Draws the same days as bars stacked by network instead of one total. */
		networks?: NetworkChart;
		label: string;
		color: string;
		formatValue: (value: number) => string;
		height?: number;
		interactive?: boolean;
		overlay?: Snippet<[ChartContext]>;
		onscrub?: (index: number | null) => void;
	} = $props();

	const stacks = $derived.by(() => {
		const [first, ...rest] = (networks?.series ?? []).map((series, index) => ({
			label: series.label,
			color: series.color,
			value: (bar: NetworkBar) => bar.values[index] ?? 0
		}));
		return first ? ([first, ...rest] as const) : null;
	});
</script>

{#if networks && stacks}
	<BarChart
		data={networks.bars}
		x="label"
		series={stacks}
		layout="stacked"
		highlight="none"
		legend
		{height}
		{interactive}
		format={formatValue}
		locale={getLocaleTag()}
		ariaLabel={label}
		{overlay}
		{onscrub}
	/>
{:else}
	<!-- The page prints the scrubbed day above, so one total carries no tooltip. -->
	<AreaChart
		data={days}
		x="label"
		series={[{ label, value: 'value', color }]}
		{height}
		{interactive}
		tooltip={false}
		format={formatValue}
		locale={getLocaleTag()}
		ariaLabel={label}
		{overlay}
		{onscrub}
	/>
{/if}
