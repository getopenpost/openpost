<script lang="ts">
	import { DonutChart } from '@openpost/ui/components/dither';

	const audience = [
		{ label: 'Bluesky', value: 1840, color: '--chart-1' as const },
		{ label: 'Instagram', value: 1690, color: '--chart-3' as const },
		{ label: 'LinkedIn', value: 720, color: '--chart-4' as const }
	];
</script>

<DonutChart data={audience} label="Followers" size={150} />
