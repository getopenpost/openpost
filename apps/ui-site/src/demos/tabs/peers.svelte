<script lang="ts">
	import * as Tabs from '@openpost/ui/components/tabs';

	const posts = {
		scheduled: ['Print sale opens Friday', 'How we mix fluorescent ink'],
		drafts: ['Five things a riso taught me'],
		published: ['Studio tour in 40 seconds', 'New tote bags']
	};
</script>

<Tabs.Root value="scheduled" class="w-full max-w-sm">
	<Tabs.List>
		<Tabs.Trigger value="scheduled">Scheduled</Tabs.Trigger>
		<Tabs.Trigger value="drafts">Drafts</Tabs.Trigger>
		<Tabs.Trigger value="published">Published</Tabs.Trigger>
	</Tabs.List>
	{#each Object.entries(posts) as [value, titles] (value)}
		<Tabs.Content {value} class="divide-y divide-border">
			{#each titles as title (title)}<p class="py-2.5 text-sm">{title}</p>{/each}
		</Tabs.Content>
	{/each}
</Tabs.Root>
