<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Command from '@openpost/ui/components/command';

	let open = $state(false);
	const pages = ['Today', 'Posts', 'Inbox', 'Ideas', 'Analytics'];
	const posts = ['Print sale opens Friday', 'How we mix fluorescent ink'];
	const close = () => (open = false);
</script>

<Button variant="outline" onclick={() => (open = true)}>Search</Button>
<Command.Dialog bind:open title="Search" description="Find a page or a post">
	<Command.Input placeholder="Search pages and posts" aria-label="Search pages and posts" />
	<Command.List>
		<Command.Empty>No matches</Command.Empty>
		<Command.Group heading="Pages">
			{#each pages as page (page)}<Command.Item onSelect={close}>{page}</Command.Item>{/each}
		</Command.Group>
		<Command.Separator />
		<Command.Group heading="Posts">
			{#each posts as post (post)}<Command.Item onSelect={close}>{post}</Command.Item>{/each}
		</Command.Group>
	</Command.List>
</Command.Dialog>
