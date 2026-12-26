<script lang="ts">
	import PostEditor from '@openpost/ui/components/post-editor.svelte';
	import type { PostTextValue } from '@openpost/platform-text/mentions';

	let post = $state.raw<PostTextValue>({
		body: 'Forty prints, two inks and one very tired machine.\n\nThe autumn sale opens Friday at ten.'
	});
</script>

<div class="w-full max-w-sm">
	<PostEditor
		id="draft"
		label="Post text"
		placeholder="What are you working on?"
		value={post}
		onchange={(next) => (post = next)}
	/>
	<p class="mt-4 text-sm text-muted-foreground tabular-nums">{300 - post.body.length} left</p>
</div>
