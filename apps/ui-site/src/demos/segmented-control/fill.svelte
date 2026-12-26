<script lang="ts">
	import SegmentedControl from '@openpost/ui/components/segmented-control';

	let period = $state<'week' | 'month' | 'year'>('month');
</script>

<div class="w-full max-w-sm">
	<SegmentedControl
		label="Period"
		fill
		value={period}
		options={[
			{ value: 'week', label: 'Week' },
			{ value: 'month', label: 'Month' },
			{ value: 'year', label: 'Year' }
		]}
		onchange={(next) => (period = next)}
	/>
</div>
