<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import PublicationReviewPreview from './publication-review-preview.svelte';

	let {
		open = $bindable(true),
		...props
	}: { open?: boolean } & ComponentProps<typeof PublicationReviewPreview> = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Client review</Dialog.Title>
			<Dialog.Description>Review</Dialog.Description>
		</Dialog.Header>
		<PublicationReviewPreview {...props} />
	</Dialog.Content>
</Dialog.Root>
