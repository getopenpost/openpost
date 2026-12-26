<script lang="ts">
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { m } from '#lib/paraglide/messages.js';

	type View = 'unread' | 'all' | 'follow-up';
	let {
		view,
		includeFollowUp,
		onchange
	}: { view: View; includeFollowUp: boolean; onchange: (view: View) => void } = $props();

	const options = $derived([
		{ value: 'all' as const, label: m.common_all() },
		{ value: 'unread' as const, label: m.inbox_read_filter_unread() },
		...(includeFollowUp
			? [
					{
						value: 'follow-up' as const,
						label: m.engagement_follow_up_filter(),
						testId: 'inbox-follow-up-filter'
					}
				]
			: [])
	]);
</script>

<SegmentedControl
	{options}
	value={view}
	label={m.grow_view_label()}
	testId="inbox-read-switch"
	{onchange}
/>
