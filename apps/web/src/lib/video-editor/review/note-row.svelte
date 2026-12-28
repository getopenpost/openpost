<script lang="ts">
	import { tick } from 'svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Textarea } from '@openpost/ui/components/textarea';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { editorSession } from '../editor.svelte';
	import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { selectNote } from './review-actions';
	import { MAX_NOTE_LENGTH, reviewStore, type PlacedNote } from './review-store.svelte';

	let { entry }: { entry: PlacedNote } = $props();
	const { note, place } = $derived(entry);
	const selected = $derived(reviewStore.selectedId === note.id);
	const done = $derived(note.doneAt !== undefined);
	let row = $state<HTMLElement>();
	let mode = $state<'edit' | 'reply' | null>(null);
	let text = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);

	$effect(() => {
		if (selected) row?.scrollIntoView({ block: 'nearest' });
	});

	async function write(kind: 'edit' | 'reply') {
		mode = kind;
		text = kind === 'edit' ? note.text : '';
		await tick();
		field?.focus();
	}

	function save() {
		const value = text.trim();
		if (!value) return;
		if (mode === 'edit') reviewStore.setText(note.id, value);
		else reviewStore.reply(note.id, 'person', value);
		mode = null;
	}

	function remove() {
		const removed = note;
		const project = editorSession.project?.id;
		reviewStore.remove(removed.id);
		showToast(m.scratchpad_deleted(), 'neutral', {
			actionLabel: m.common_undo(),
			onAction: () => {
				if (editorSession.project?.id === project) reviewStore.restore(removed);
			}
		});
	}

	const entries = $derived<ObjectMenuEntry[]>([
		{
			kind: 'item',
			id: 'edit',
			label: m.scratchpad_edit(),
			icon: 'edit',
			run: () => void write('edit')
		},
		{
			kind: 'item',
			id: 'delete',
			label: m.scratchpad_delete(),
			icon: 'delete',
			destructive: true,
			run: remove
		}
	]);
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<article
				{...props}
				bind:this={row}
				data-selected={selected}
				class="space-y-1 border-b border-[var(--video-editor-border)] px-2.5 py-1.5 data-[selected=true]:bg-[var(--video-editor-selection)]"
			>
				<div class="flex items-center gap-1">
					{#if place.present}
						<Button
							variant="ghost"
							size="xs"
							class="-ms-2 text-[var(--video-editor-accent-strong)] tabular-nums"
							onclick={() => selectNote(entry)}
						>
							<span dir="ltr">{formatTimelinePreviewTimecode(place.frame, timelineStore.fps)}</span>
						</Button>
					{:else}
						<span class="text-[var(--video-editor-muted)]">{m.video_editor_note_cut()}</span>
					{/if}
					{#if note.area}
						<span
							class="shrink-0 text-[var(--video-editor-muted)]"
							role="img"
							aria-label={m.video_editor_note_marked()}
							><ProtectedIcon icon="editor-marquee-ellipse" class="size-3.5" /></span
						>
					{/if}
					<div class="ms-auto -me-1">
						<ObjectActionsMenu
							{entries}
							label={m.common_more_actions()}
							class="size-7 [@media(pointer:coarse)]:size-11"
						/>
					</div>
				</div>
				{#if mode !== 'edit'}
					{#if note.author === 'agent'}<strong class="font-medium"
							>{m.video_editor_review_agent()}</strong
						>{/if}
					<p dir="auto" class="whitespace-pre-wrap">{note.text}</p>
				{/if}
				{#each note.replies as reply (reply.id)}
					<div class="border-s-2 border-[var(--video-editor-border)] ps-2">
						<span class="font-medium text-[var(--video-editor-muted)]"
							>{reply.author === 'person' ? m.preview_you() : m.video_editor_review_agent()}</span
						>
						<p dir="auto" class="whitespace-pre-wrap">{reply.text}</p>
					</div>
				{/each}
				{#if mode}
					<Textarea
						size="xs"
						rows={2}
						class="max-h-40"
						dir="auto"
						bind:ref={field}
						bind:value={text}
						maxlength={MAX_NOTE_LENGTH}
						aria-label={mode === 'edit' ? m.scratchpad_edit() : m.engagement_reply()}
						onkeydown={(event) => {
							if (event.isComposing) return;
							if (event.key === 'Enter' && !event.shiftKey) {
								event.preventDefault();
								save();
							} else if (event.key === 'Escape') {
								event.stopPropagation();
								mode = null;
							}
						}}
					/>
					<div class="flex flex-wrap gap-1">
						<Button size="xs" variant="outline" disabled={!text.trim()} onclick={save}
							>{mode === 'edit' ? m.common_save() : m.engagement_send_reply()}</Button
						>
						<Button size="xs" variant="ghost" onclick={() => (mode = null)}
							>{m.common_cancel()}</Button
						>
					</div>
				{:else}
					<div class="-ms-2 flex flex-wrap gap-1 text-[var(--video-editor-muted)]">
						<Button size="xs" variant="ghost" onclick={() => write('reply')}
							>{m.engagement_reply()}</Button
						>
						<Button
							size="xs"
							variant="ghost"
							onclick={() => {
								if (selected) reviewStore.selectedId = null;
								reviewStore.setDone(note.id, !done);
							}}>{done ? m.video_editor_note_reopen() : m.common_done()}</Button
						>
					</div>
				{/if}
			</article>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content class="min-w-52">
		<ObjectMenuEntries kind="context" {entries} />
	</ContextMenu.Content>
</ContextMenu.Root>
