<!-- One measure over the period, stacked by network. -->
<script lang="ts">
	import { BarChart, type ChartContext } from '@openpost/ui/components/dither';
	import type { ComponentProps, Snippet } from 'svelte';
	import type { NetworkBar, NetworkChart } from '#lib/analytics-chart.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	let {
		networks,
		label,
		formatValue,
		detail,
		height = 200,
		interactive = true,
		overlay,
		onscrub
	}: {
		networks: NetworkChart;
		label: string;
		formatValue: (value: number) => string;
		detail?: ComponentProps<typeof BarChart<NetworkBar>>['detail'];
		height?: number;
		interactive?: boolean;
		overlay?: Snippet<[ChartContext]>;
		onscrub?: (index: number | null) => void;
	} = $props();

	const stacks = $derived.by(() => {
		const [first, ...rest] = networks.series.map((series, index) => ({
			label: series.label,
			color: series.color,
			value: (bar: NetworkBar) => bar.values[index] ?? 0
		}));
		return first ? ([first, ...rest] as const) : null;
	});
	/** The measure's own name is already above the chart. A network's name is not. */
	const legend = $derived(networks.series.some((series) => series.label !== label));
</script>

{#if stacks}
	<BarChart
		data={networks.bars}
		x="label"
		series={stacks}
		layout="stacked"
		highlight="none"
		{legend}
		{height}
		{interactive}
		{detail}
		format={formatValue}
		locale={getLocaleTag()}
		ariaLabel={label}
		{overlay}
		{onscrub}
	/>
{/if}
