<script lang="ts">
	import { Heatmap } from '@openpost/ui/components/dither';

	// A post most weekdays, more in autumn.
	const days = Array.from({ length: 365 }, (_, index) => {
		const date = new Date(Date.UTC(2025, 10, 1 + index));
		const busy = date.getUTCMonth() > 7 ? 2 : 0;
		const weekend = date.getUTCDay() % 6 === 0;
		return { date, value: weekend ? 0 : ((index * 7) % 3) + busy };
	});
</script>

<Heatmap
	data={days}
	weekStart={1}
	color="--chart-4"
	formatValue={(value) => `${value} posts`}
	summary="Posts by day over a year"
/>
