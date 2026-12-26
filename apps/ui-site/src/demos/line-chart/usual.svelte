<script lang="ts">
	import { LineChart } from '@openpost/ui/components/dither';

	const posts = [
		{ day: 'Mon', views: 640, low: 480, high: 820 },
		{ day: 'Tue', views: 910, low: 520, high: 870 },
		{ day: 'Wed', views: 720, low: 560, high: 900 },
		{ day: 'Thu', views: 1180, low: 590, high: 940 },
		{ day: 'Fri', views: 1420, low: 640, high: 1010 },
		{ day: 'Sat', views: 860, low: 600, high: 980 }
	];
</script>

<LineChart
	data={posts}
	x="day"
	markers="all"
	series={[
		{
			label: 'Views',
			value: 'views',
			color: '--chart-5',
			range: { low: 'low', high: 'high', color: 'grey' }
		}
	]}
	ariaLabel="Views against the usual range"
/>
