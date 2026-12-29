<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { m } from '#lib/paraglide/messages.js';
	import type { ComposerAIBuilder } from './ai-builder.svelte';

	// The review for dropping a destination's media requirement.
	let { ai }: { ai: ComposerAIBuilder } = $props();
	const uid = $props.id();
</script>

<Dialog.Root
	open={!!ai.requirementReviewId}
	onOpenChange={(open) => {
		if (!open) ai.requirementReviewId = '';
	}}
>
	<Dialog.Content mobileLayout="sheet" class="sm:max-w-lg">
		<Dialog.Header
			><Dialog.Title>{m.ideate_review_without_media()}</Dialog.Title><Dialog.Description
				>{m.ideate_review_without_media_description()}</Dialog.Description
			></Dialog.Header
		>
		<div class="grid gap-2">
			<Label for="{uid}-text">{m.common_post_text()}</Label>
			<Textarea id="{uid}-text" bind:value={ai.requirementReviewText} rows={5} />
		</div>
		<Dialog.Footer
			><Button variant="outline" onclick={() => (ai.requirementReviewId = '')}
				>{m.common_cancel()}</Button
			><Button disabled={!ai.requirementReviewText.trim()} onclick={ai.saveRequirementWithoutMedia}
				>{m.ideate_save_without_media()}</Button
			></Dialog.Footer
		>
	</Dialog.Content>
</Dialog.Root>
