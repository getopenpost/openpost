<script lang="ts">
	import { AreaChart } from '@openpost/ui/components/dither';

	const weeks = [
		{ week: '1 Sep', bluesky: 420, instagram: 910, linkedin: 260 },
		{ week: '8 Sep', bluesky: 510, instagram: 870, linkedin: 340 },
		{ week: '15 Sep', bluesky: 680, instagram: 1120, linkedin: 310 },
		{ week: '22 Sep', bluesky: 640, instagram: 1430, linkedin: 420 },
		{ week: '29 Sep', bluesky: 890, instagram: 1390, linkedin: 560 },
		{ week: '6 Oct', bluesky: 1040, instagram: 1720, linkedin: 610 }
	];
</script>

<AreaChart
	data={weeks}
	x="week"
	stack="stacked"
	series={[
		{ label: 'Bluesky', value: 'bluesky', color: '--chart-1' },
		{ label: 'Instagram', value: 'instagram', color: '--chart-3' },
		{ label: 'LinkedIn', value: 'linkedin', color: '--chart-4' }
	]}
	ariaLabel="Views by network"
/>
