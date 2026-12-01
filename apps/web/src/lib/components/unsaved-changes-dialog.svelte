<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';

	interface Props {
		changes: UnsavedChangesContext;
	}

	let { changes }: Props = $props();
	const request = $derived(changes.request);
</script>

<Dialog.Root
	open={Boolean(request)}
	onOpenChange={(open) => {
		if (!open) changes.answer(false);
	}}
>
	<Dialog.Content showCloseButton={false} class="sm:max-w-md" data-testid="unsaved-changes-dialog">
		<Dialog.Header>
			<Dialog.Title>
				{request?.blocking ? m.unsaved_changes_wait_title() : m.unsaved_changes_title()}
			</Dialog.Title>
			<Dialog.Description>{request?.message}</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			{#if request?.blocking}
				<Button class="w-full sm:w-auto" onclick={() => changes.answer(false)}>
					{m.common_done()}
				</Button>
			{:else}
				<Button variant="outline" class="w-full sm:w-auto" onclick={() => changes.answer(false)}>
					{m.unsaved_changes_keep_editing()}
				</Button>
				<Button variant="destructive" class="w-full sm:w-auto" onclick={() => changes.answer(true)}>
					{m.unsaved_changes_discard()}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
