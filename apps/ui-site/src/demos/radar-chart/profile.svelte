<script lang="ts">
	import { RadarChart } from '@openpost/ui/components/dither';
</script>

<RadarChart
	axes={['Views', 'Likes', 'Replies', 'Shares', 'Clicks']}
	series={[
		{ label: 'Bluesky', values: [62, 71, 88, 54, 40], color: '--chart-1' },
		{ label: 'Instagram', values: [90, 84, 37, 46, 58], color: '--chart-3' }
	]}
	max={100}
	size={280}
/>
