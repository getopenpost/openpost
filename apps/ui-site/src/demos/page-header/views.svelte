<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import PageHeader from '@openpost/web/lib/components/page-header.svelte';

	let view = $state('calendar');
	const text = $derived(view === 'calendar' ? 'Three posts this week.' : 'Eleven posts in all.');
</script>

<div class="@container">
	<PageHeader title="Posts" actionLayout="inline">
		{#snippet views()}
			<Tabs.Root bind:value={view}>
				<Tabs.List aria-label="View">
					<Tabs.Trigger value="calendar">Calendar</Tabs.Trigger>
					<Tabs.Trigger value="list">List</Tabs.Trigger>
				</Tabs.List>
			</Tabs.Root>
		{/snippet}
		{#snippet actions()}
			<Button variant="outline" onclick={() => (view = 'calendar')}>Today</Button>
		{/snippet}
	</PageHeader>
	<p class="mt-6 text-sm text-muted-foreground">{text}</p>
</div>
