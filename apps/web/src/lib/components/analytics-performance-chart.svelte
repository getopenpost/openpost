<script lang="ts">
	import { AreaChart, type ChartContext } from '@openpost/ui/components/dither';
	import type { Snippet } from 'svelte';
	import type { DailyValue } from '#lib/analytics-chart.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	let {
		days,
		label,
		color,
		formatValue,
		height = 200,
		interactive = true,
		overlay,
		onscrub
	}: {
		days: DailyValue[];
		label: string;
		color: string;
		formatValue: (value: number) => string;
		height?: number;
		interactive?: boolean;
		overlay?: Snippet<[ChartContext]>;
		onscrub?: (index: number | null) => void;
	} = $props();
</script>

<!-- The page prints the scrubbed day in its headline, so the chart carries no tooltip. -->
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
