<script lang="ts">
	import PostEditor from '@openpost/ui/components/post-editor.svelte';
	import type { PostTextValue } from '@openpost/platform-text/mentions';

	let post = $state.raw<PostTextValue>({
		body: 'Order before Friday: https://littletram.example/sale #riso'
	});

	const highlight = (text: string) =>
		[...text.matchAll(/https?:\/\/\S+|#\w+/g)].map((match) => ({
			start: match.index,
			end: match.index + match[0].length,
			class: 'text-link'
		}));
</script>

<div class="w-full max-w-sm">
	<PostEditor
		id="link-draft"
		label="Post with a link"
		value={post}
		onchange={(next) => (post = next)}
		{highlight}
	/>
</div>
