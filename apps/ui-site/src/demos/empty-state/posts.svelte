<script lang="ts">
	import EmptyState from '@openpost/web/lib/components/empty-state.svelte';

	let started = $state(false);
</script>

{#if started}
	<EmptyState
		themeIconRole="compose"
		title="One draft"
		description="“Print sale opens Friday” is ready for a date."
		headingLevel={3}
		actionLabel="Start over"
		onAction={() => (started = false)}
	/>
{:else}
	<EmptyState
		themeIconRole="calendar"
		title="Nothing scheduled"
		description="Posts with a date show up here."
		headingLevel={3}
		actionLabel="Write a post"
		onAction={() => (started = true)}
	/>
{/if}
