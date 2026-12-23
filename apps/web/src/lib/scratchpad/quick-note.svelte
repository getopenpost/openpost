<!-- One field over any page: write a thought, press Enter, carry on. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { isQuickNoteShortcut } from '#lib/shortcuts.ts';
	import { showToast } from '#lib/toast.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { captureNote } from './client.ts';
	import { quickNote } from './quick-note-state.svelte.ts';

	let files = $state.raw<File[]>([]);
	let busy = $state(false);
	let error = $state('');
	const ready = $derived(Boolean(quickNote.text.trim() || files.length));

	async function save() {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (busy || !workspaceId || !ready) return;
		busy = true;
		error = '';
		try {
			const note = await captureNote(workspaceId, quickNote.text, files);
			quickNote.open = false;
			quickNote.text = '';
			files = [];
			showToast(m.scratchpad_note_saved(), 'success', {
				actionLabel: m.video_editor_export_open(),
				onAction: () => void goto(resolveAppPath('/ideate#scratch-' + note.id))
			});
		} catch (cause) {
			error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (!isQuickNoteShortcut(event)) return;
		event.preventDefault();
		quickNote.open = true;
	}}
/>

<Dialog.Root bind:open={quickNote.open} onOpenChange={() => (error = '')}>
	<Dialog.Content class="gap-3 sm:max-w-lg" data-testid="quick-note">
		<Dialog.Header>
			<Dialog.Title>{m.create_work_new()}</Dialog.Title>
			<Dialog.Description>{m.scratchpad_shared()}</Dialog.Description>
		</Dialog.Header>
		<form
			class="grid min-w-0 gap-3"
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<Textarea
				bind:value={quickNote.text}
				aria-label={m.create_work_new()}
				placeholder={m.scratchpad_placeholder()}
				dir="auto"
				rows={3}
				maxlength={50000}
				readonly={busy}
				class="max-h-60 min-h-24 md:text-base/relaxed"
				onkeydown={(event) => {
					if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
					event.preventDefault();
					void save();
				}}
				onpaste={(event) => {
					const pasted = Array.from(event.clipboardData?.files ?? []);
					if (!pasted.length) return;
					event.preventDefault();
					files = [...files, ...pasted];
				}}
			/>
			{#each files as file, index (file)}
				<div class="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
					<span class="min-w-0 flex-1 truncate">{file.name}</span>
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={busy}
						onclick={() => (files = files.filter((_, i) => i !== index))}
						>{m.common_remove()}</Button
					>
				</div>
			{/each}
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<div class="flex justify-end">
				<Button type="submit" disabled={busy || !ready}
					>{busy ? m.common_saving() : m.scratchpad_save_note()}</Button
				>
			</div>
		</form>
	</Dialog.Content>
</Dialog.Root>
