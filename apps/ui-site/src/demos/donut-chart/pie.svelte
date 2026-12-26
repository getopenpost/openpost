<script lang="ts">
	import { DonutChart } from '@openpost/ui/components/dither';

	const formats = [
		{ label: 'Images', value: 34, color: '--chart-2' as const },
		{ label: 'Videos', value: 21, color: '--chart-5' as const },
		{ label: 'Text', value: 12, color: 'grey' as const }
	];
</script>

<DonutChart data={formats} label="Posts" mode="pie" fill="hatched" />
