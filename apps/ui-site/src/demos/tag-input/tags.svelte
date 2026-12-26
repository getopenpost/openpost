<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import TagInput from '@openpost/web/lib/components/tag-input.svelte';

	let tags = $state('risograph, ceramics, print sale');
</script>

<div class="w-full max-w-sm">
	<Label for="post-tags">Tags</Label>
	<TagInput
		id="post-tags"
		value={tags}
		placeholder="Add a tag"
		onChange={(next) => (tags = next)}
	/>
</div>
