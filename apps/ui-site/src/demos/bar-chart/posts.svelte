<script lang="ts">
	import { BarChart } from '@openpost/ui/components/dither';

	const days = [
		{ day: 'Mon', replies: 12 },
		{ day: 'Tue', replies: 19 },
		{ day: 'Wed', replies: 9 },
		{ day: 'Thu', replies: 27 },
		{ day: 'Fri', replies: 34 },
		{ day: 'Sat', replies: 21 },
		{ day: 'Sun', replies: 16 }
	];
</script>

<div class="w-full">
	<BarChart
		data={days}
		x="day"
		series={[{ label: 'Replies', value: 'replies', color: '--chart-1' }]}
		highlight="max"
		height={180}
		ariaLabel="Replies by weekday"
	/>
</div>
