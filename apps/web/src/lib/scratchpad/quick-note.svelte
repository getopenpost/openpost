<!-- One field over any page: write a thought, press Enter, carry on. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { isQuickNoteShortcut, isVoiceNoteShortcut } from '#lib/shortcuts.ts';
	import { insertIntoField } from '#lib/voice-note/insert-text.ts';
	import { toggleMicrophone } from '#lib/voice-note/surfaces.ts';
	import VoiceNote from '#lib/voice-note/voice-note.svelte';
	import { showToast } from '#lib/toast.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { captureNote } from './client.ts';
	import { quickNote, speakQuickNote } from './quick-note-state.svelte.ts';

	let files = $state.raw<File[]>([]);
	let busy = $state(false);
	let error = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);
	/** The words were said, so they may want turning into posts rather than keeping. */
	let spoken = $state(false);
	const builder = createQuery(() => ({
		...publicationBuilderConfigQuery(),
		enabled: quickNote.open && spoken
	}));
	const ready = $derived(Boolean(quickNote.text.trim() || files.length));

	async function save(makeDrafts = false) {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (busy || !workspaceId || !ready) return;
		busy = true;
		error = '';
		try {
			const note = await captureNote(workspaceId, quickNote.text, files);
			quickNote.open = false;
			quickNote.text = '';
			files = [];
			if (makeDrafts) {
				ideate.show({
					workspaceId,
					contextKey: `note:${note.id}`,
					scratchpad: { item_id: note.id, expected_revision: note.revision },
					input: { workspace_id: workspaceId, account_ids: [], idea: note.text }
				});
				return;
			}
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
		if (isVoiceNoteShortcut(event)) {
			event.preventDefault();
			if (!toggleMicrophone()) speakQuickNote();
			return;
		}
		if (!isQuickNoteShortcut(event)) return;
		event.preventDefault();
		quickNote.open = true;
	}}
/>

<Dialog.Root
	bind:open={quickNote.open}
	onOpenChange={() => (error = '')}
	onOpenChangeComplete={(open) => {
		if (!open) quickNote.speak = spoken = false;
	}}
>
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
				bind:ref={field}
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
			<div class="flex min-w-0 items-center gap-1">
				<VoiceNote
					name="quick-note"
					class="-ms-2"
					start={quickNote.speak}
					saved={!quickNote.text}
					held
					insert={(text) => (spoken = insertIntoField(field, text))}
				/>
				{#if spoken && builder.data?.available && quickNote.text.trim()}
					<Button type="button" variant="ghost" disabled={busy} onclick={() => void save(true)}
						><ThemeIcon role="sparkles" class="size-4" />{m.voice_note_make_drafts()}</Button
					>
				{/if}
				<Button type="submit" class="ms-auto" disabled={busy || !ready}
					>{busy ? m.common_saving() : m.scratchpad_save_note()}</Button
				>
			</div>
		</form>
	</Dialog.Content>
</Dialog.Root>
