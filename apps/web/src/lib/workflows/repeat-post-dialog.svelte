<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Label } from '@openpost/ui/components/label';
	import { workflowDraftCreation } from './api';
	import { intervalOptions, repeatPostDefinition } from './catalog';
	import Choice from './choice.svelte';

	let {
		post,
		onclose
	}: {
		post: components['schemas']['PublicationResponse'];
		onclose: () => void;
	} = $props();

	const createWorkflowDraft = workflowDraftCreation();
	let minutes = $state(10080);
	let busy = $state(false);
	let savedID = $state('');
	let error = $state('');
	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});
	const title = $derived(post.title.trim() || post.source_text.trim() || m.common_untitled_post());

	// Workflow names are limited to 100 UTF-8 bytes.
	function workflowName() {
		const name = m.repeat_post_title({ title });
		const bytes = new TextEncoder();
		const buffer = new Uint8Array(100);
		const { read } = bytes.encodeInto(name, buffer);
		return name.slice(0, read).trim();
	}

	async function create() {
		if (busy || savedID) return;
		busy = true;
		error = '';
		try {
			const workflow = await createWorkflowDraft(
				post.workspace_id,
				{ name: workflowName(), definition: repeatPostDefinition(post, minutes) },
				{ postID: post.id, revision: post.revision, minutes }
			);
			if (disposed) return;
			savedID = workflow.id;
			await goto(resolveAppPath('/workflows/' + savedID));
		} catch (cause) {
			if (!disposed && !savedID && !isAbortError(cause))
				error = toUserMessage(cause, m.workflows_operation_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root
	open
	onOpenChange={(open) => {
		if (!open && !busy) onclose();
	}}
>
	<Dialog.Content
		class="sm:max-w-md"
		aria-busy={busy}
		showCloseButton={!busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
		overlayProps={{
			// Bits defers outside presses until after the save may have settled.
			onpointerdown: busy ? (event) => event.stopPropagation() : undefined
		}}
	>
		<Dialog.Header>
			<Dialog.Title>{m.repeat_post_action()}</Dialog.Title>
			<Dialog.Description
				>{savedID && !busy
					? m.workflows_saved_unpublished()
					: m.repeat_post_help()}</Dialog.Description
			>
		</Dialog.Header>
		<p dir="auto" class="line-clamp-2 text-sm font-medium wrap-anywhere">{title}</p>
		{#if savedID && !busy}
			<Dialog.Footer>
				<Button variant="outline" onclick={onclose}>{m.common_close()}</Button>
				<Button href={resolveAppPath('/workflows/' + savedID)}>{m.common_open_draft()}</Button>
			</Dialog.Footer>
		{:else}
			<div class="space-y-2">
				<Label for="repeat-post-interval">{m.workflows_interval_minutes()}</Label>
				<Choice
					id="repeat-post-interval"
					label={m.workflows_interval_minutes()}
					value={String(minutes)}
					options={intervalOptions(minutes)}
					disabled={busy}
					onchange={(value) => (minutes = Number(value))}
				/>
			</div>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<Dialog.Footer>
				<Button variant="outline" disabled={busy} onclick={onclose}>{m.common_cancel()}</Button>
				<Button disabled={busy} onclick={create}>{m.workflows_comment_create()}</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
