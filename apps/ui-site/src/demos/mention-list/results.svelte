<script lang="ts">
	import MentionList from '@openpost/ui/components/mention-list.svelte';
	import { getUiMessages } from '@openpost/ui/messages';

	const people = ['Tile Press', 'Ticket Office', 'Tiny Bindery'];
	const list = $state({
		items: people.map((label) => ({
			label,
			detail: `@${label.toLowerCase().replace(' ', '')}.example`,
			target: { provider: 'bluesky' as const, kind: 'person' as const, id: label }
		})),
		selected: 0,
		error: '',
		loading: false,
		hint: '',
		choose: (index: number) => (list.selected = index),
		retry: () => {}
	});
</script>

<MentionList id="people" m={getUiMessages()} state={list} />
