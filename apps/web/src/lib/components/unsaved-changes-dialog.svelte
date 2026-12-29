<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';

	interface Props {
		changes: UnsavedChangesContext;
	}

	let { changes }: Props = $props();
	const request = $derived(changes.request);
	let armed = $state(false);
	$effect(() => {
		if (!request) armed = false;
	});
</script>

<Dialog.Root
	open={Boolean(request)}
	onOpenChange={(open) => {
		if (!open) changes.answer(false);
	}}
>
	<Dialog.Content showCloseButton={false} class="sm:max-w-md" data-testid="unsaved-changes-dialog">
		<div class="flex gap-4 max-sm:flex-col">
			{#if !request?.blocking}<RemoveMark kind="stop" {armed} />{/if}
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>
					{request?.blocking ? m.unsaved_changes_wait_title() : m.unsaved_changes_title()}
				</Dialog.Title>
				<Dialog.Description>{request?.message}</Dialog.Description>
			</Dialog.Header>
		</div>
		<Dialog.Footer>
			{#if request?.blocking}
				<Button onclick={() => changes.answer(false)}>
					{m.common_done()}
				</Button>
			{:else}
				<Button variant="outline" onclick={() => changes.answer(false)}>
					{m.common_keep_editing()}
				</Button>
				<Button
					variant="destructive"
					onclick={() => changes.answer(true)}
					onpointerenter={() => (armed = true)}
					onpointerleave={() => (armed = false)}
					onfocus={() => (armed = true)}
					onblur={() => (armed = false)}
				>
					{m.unsaved_changes_discard()}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
