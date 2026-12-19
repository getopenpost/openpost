<script lang="ts">
	import { AreaChart, BarChart } from '@openpost/ui/components/dither';
	import type { PerformanceChart } from '#lib/analytics-chart.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	let {
		chart,
		label,
		formatValue,
		interactive = true
	}: {
		chart: PerformanceChart;
		label: string;
		formatValue: (value: number) => string;
		interactive?: boolean;
	} = $props();

	const chartProps = $derived({
		data: chart.rows,
		series: chart.series,
		height: interactive ? 280 : 200,
		interactive,
		legend: !interactive || chart.series.length > 1,
		format: formatValue,
		locale: getLocaleTag(),
		ariaLabel: label
	});
</script>

{#if chart.metric === 'followers'}
	<AreaChart {...chartProps} x="label" />
{:else}
	<BarChart {...chartProps} x="label" layout="stacked" />
{/if}
