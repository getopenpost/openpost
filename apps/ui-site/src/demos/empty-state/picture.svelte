<script lang="ts">
	import * as Tabs from '@openpost/ui/components/tabs';
	import EmptyPicture from '@openpost/web/lib/components/empty-picture.svelte';
	import EmptyState from '@openpost/web/lib/components/empty-state.svelte';

	const pages = [
		{ of: 'inbox', name: 'Inbox', title: 'No messages', text: 'Replies and comments land here.' },
		{
			of: 'media',
			name: 'Media',
			title: 'No media',
			text: 'Add photos of prints, cups and people.'
		},
		{ of: 'links', name: 'Links', title: 'No links', text: 'Make one and see who follows it.' }
	] as const;
</script>

<Tabs.Root value="inbox">
	<Tabs.List class="mx-auto">
		{#each pages as { of, name } (of)}<Tabs.Trigger value={of}>{name}</Tabs.Trigger>{/each}
	</Tabs.List>
	{#each pages as { of, title, text } (of)}
		<Tabs.Content value={of}>
			<EmptyState themeIconRole="inbox" {title} description={text} headingLevel={3}>
				{#snippet picture()}<EmptyPicture {of} />{/snippet}
			</EmptyState>
		</Tabs.Content>
	{/each}
</Tabs.Root>
