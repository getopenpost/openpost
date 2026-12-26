<script lang="ts">
	import { AreaChart } from '@openpost/ui/components/dither';

	const views = [820, 940, 1310, 1180, 1620, 2240, 2010, 2480].map((value, index) => ({
		day: `${index + 13} Oct`,
		value
	}));
</script>

<div class="w-full">
	<AreaChart
		data={views}
		x="day"
		series={[{ label: 'Views', value: 'value', color: '--chart-5' }]}
		height={180}
		ariaLabel="Views by day"
	/>
</div>
