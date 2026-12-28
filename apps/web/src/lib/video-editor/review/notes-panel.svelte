<script lang="ts">
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Disclosure } from '#lib/components/editor-density/index.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '../preview/timeline-preview-scrub';
	import type { EditorLayout } from '../shell/editor-layout.svelte';
	import { setCurrentFrame } from '../timeline/actions/items';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { MAX_NOTE_LENGTH, reviewStore } from './review-store.svelte';
	import Approval from './approval.svelte';
	import NoteRow from './note-row.svelte';

	let { layout }: { layout: EditorLayout } = $props();
	let field = $state<HTMLTextAreaElement | null>(null);
	let doneOpen = $state(false);
	const frame = $derived(reviewStore.draftFrame ?? timelineStore.currentFrame);
	const marked = $derived(reviewStore.draftArea !== null);

	$effect(() => {
		if (!field || !reviewStore.focusComposer || !layout.notesVisible) return;
		reviewStore.focusComposer = false;
		field.focus();
	});

	$effect(() => {
		if (reviewStore.doneNotes.some(({ note }) => note.id === reviewStore.selectedId))
			doneOpen = true;
	});

	function add() {
		const text = reviewStore.draftText.trim();
		if (!text || reviewStore.drawing) return;
		reviewStore.addNote({
			text,
			author: 'person',
			frame,
			area: reviewStore.draftArea ?? undefined
		});
		reviewStore.clearDraft();
		field?.focus();
	}

	function clearMark() {
		reviewStore.drawing = false;
		reviewStore.draftArea = null;
		if (!reviewStore.draftText) reviewStore.draftFrame = null;
	}

	function mark() {
		if (marked || reviewStore.drawing) {
			clearMark();
			return;
		}
		reviewStore.holdMoment();
		timelinePreviewScrub.clear();
		setCurrentFrame(frame);
		reviewStore.startNote();
		reviewStore.drawing = true;
		if (layout.viewportWidth < 1024) layout.mobileEditPane = 'program';
	}

	function keydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			add();
		} else if (event.key === 'Escape') {
			event.stopPropagation();
			if (marked || reviewStore.drawing) clearMark();
			else {
				if (!reviewStore.draftText) reviewStore.draftFrame = null;
				field?.blur();
			}
		}
	}
</script>

<div
	data-density="editor"
	class="min-w-0 text-xs leading-4 [overflow-wrap:anywhere] text-[var(--video-editor-text)]"
>
	{#if reviewStore.openRequest}
		{#key reviewStore.openRequest.id}
			<Approval request={reviewStore.openRequest} />
		{/key}
	{/if}
	<div class="space-y-1.5 border-b border-[var(--video-editor-border)] p-2.5">
		<Textarea
			bind:ref={field}
			size="xs"
			rows={2}
			dir="auto"
			class="max-h-40"
			aria-label={m.people_note_add()}
			placeholder={m.video_editor_note_placeholder()}
			maxlength={MAX_NOTE_LENGTH}
			value={reviewStore.draftText}
			oninput={(event) => {
				const text = event.currentTarget.value;
				if (text && !reviewStore.draftText) reviewStore.holdMoment();
				if (!text && !marked && !reviewStore.drawing) reviewStore.draftFrame = null;
				reviewStore.draftText = text;
			}}
			onkeydown={keydown}
		/>
		<div class="flex flex-wrap items-center gap-1">
			<span class="me-auto text-[var(--video-editor-muted)] tabular-nums">
				<bdi dir="ltr">{formatTimelinePreviewTimecode(frame, timelineStore.fps)}</bdi>
			</span>
			<div class="ms-auto flex flex-wrap items-center justify-end gap-1">
				<Button
					size="xs"
					variant="ghost"
					aria-pressed={reviewStore.drawing || marked}
					onclick={mark}
				>
					<ProtectedIcon icon="editor-marquee-ellipse" class="size-3.5" />
					{marked
						? m.video_editor_note_unmark()
						: reviewStore.drawing
							? m.common_cancel()
							: m.video_editor_note_mark()}
				</Button>
				<Button
					size="xs"
					variant="outline"
					disabled={!reviewStore.draftText.trim() || reviewStore.drawing}
					onclick={add}>{m.common_add()}</Button
				>
			</div>
		</div>
	</div>
	{#each reviewStore.openNotes as entry (entry.note.id)}
		<NoteRow {entry} />
	{:else}
		{#if !reviewStore.doneNotes.length}
			<EmptyState
				size="sm"
				variant="muted"
				themeIconRole="feedback"
				title={m.video_editor_notes_empty()}
				description={m.video_editor_notes_empty_hint()}
				headingLevel={3}
			/>
		{/if}
	{/each}
	{#if reviewStore.doneNotes.length}
		<Disclosure
			bind:open={doneOpen}
			label={m.video_editor_notes_done({ count: reviewStore.doneNotes.length })}
		>
			{#each reviewStore.doneNotes as entry (entry.note.id)}
				<NoteRow {entry} />
			{/each}
		</Disclosure>
	{/if}
</div>
