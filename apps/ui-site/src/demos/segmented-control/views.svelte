<script lang="ts">
	import SegmentedControl from '@openpost/ui/components/segmented-control';

	let view = $state<'unread' | 'all' | 'later'>('unread');
</script>

<SegmentedControl
	label="Show"
	value={view}
	options={[
		{ value: 'unread', label: 'Unread', count: 7 },
		{ value: 'all', label: 'All' },
		{ value: 'later', label: 'Follow up', count: 2 }
	]}
	onchange={(next) => (view = next)}
/>
