<script lang="ts">
	import PostEditor from '@openpost/ui/components/post-editor.svelte';
	import type { MentionCandidate, PostTextValue } from '@openpost/platform-text/mentions';

	const people: MentionCandidate[] = ['Tile Press', 'Ticket Office', 'Tiny Bindery'].map(
		(label) => {
			const handle = `${label.toLowerCase().replace(' ', '')}.example`;
			const id = `did:plc:${handle}`;
			return {
				label,
				detail: `@${handle}`,
				target: { provider: 'bluesky', kind: 'person', id, handle }
			};
		}
	);
	let post = $state.raw<PostTextValue>({ body: 'Printed with ' });

	const lookup = async (query: string) =>
		people.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase()));
</script>

<div class="min-h-24 w-full max-w-sm">
	<PostEditor
		id="mention-draft"
		label="Post with mentions"
		placeholder="Type @ti"
		value={post}
		onchange={(next) => (post = next)}
		mentionScope={{ provider: 'bluesky' }}
		{lookup}
	/>
</div>
