<script lang="ts">
	import { LineChart } from '@openpost/ui/components/dither';

	const months = [
		{ month: 'May', bluesky: 610, instagram: 1240 },
		{ month: 'Jun', bluesky: 720, instagram: 1290 },
		{ month: 'Jul', bluesky: 940, instagram: 1380 },
		{ month: 'Aug', bluesky: 1180, instagram: 1420 },
		{ month: 'Sep', bluesky: 1510, instagram: 1560 },
		{ month: 'Oct', bluesky: 1840, instagram: 1690 }
	];
</script>

<div class="w-full">
	<LineChart
		data={months}
		x="month"
		series={[
			{ label: 'Bluesky', value: 'bluesky', color: '--chart-1' },
			{ label: 'Instagram', value: 'instagram', color: '--chart-3' }
		]}
		height={170}
		ariaLabel="Followers by month"
	/>
</div>
