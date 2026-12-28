<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { areaFromPoints } from './notes';
	import { selectNote } from './review-actions';
	import { reviewStore, type PlacedNote } from './review-store.svelte';
	import type { ReviewNoteArea } from './types';

	let { openNotes }: { openNotes: () => void } = $props();

	let start: { id: number; x: number; y: number } | undefined;
	let outline = $state.raw<ReviewNoteArea | null>(null);
	const nearby = $derived.by(() => {
		if (!reviewStore.openNotes.length) return [];
		const frame = timelineStore.currentFrame;
		return reviewStore.openNotes.filter(
			({ place }) => place.present && Math.abs(place.frame - frame) <= timelineStore.fps / 4
		);
	});

	function point(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
		const bounds = event.currentTarget.getBoundingClientRect();
		return {
			x: (event.clientX - bounds.x) / bounds.width,
			y: (event.clientY - bounds.y) / bounds.height
		};
	}

	function finish(area: ReviewNoteArea | null) {
		start = undefined;
		outline = null;
		reviewStore.drawing = false;
		reviewStore.startNote(area);
		if (!area && !reviewStore.draftText) reviewStore.draftFrame = null;
		reviewStore.focusComposer = true;
		openNotes();
	}

	$effect(() => {
		if (!reviewStore.drawing) return;
		function escape(event: KeyboardEvent) {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			finish(null);
		}
		window.addEventListener('keydown', escape, true);
		return () => {
			window.removeEventListener('keydown', escape, true);
			start = undefined;
			outline = null;
		};
	});
</script>

{#snippet mark(area: ReviewNoteArea)}
	<span
		class="pointer-events-none absolute rounded-md border-2 border-[var(--video-editor-accent)] ring-1 ring-[var(--video-editor-panel)]"
		style:inset-inline-start={area.x * 100 + '%'}
		style:top={area.y * 100 + '%'}
		style:width={(area.width ?? 0) * 100 + '%'}
		style:height={(area.height ?? 0) * 100 + '%'}
		class:spot={area.width === undefined}
	></span>
{/snippet}

{#snippet pin(entry: PlacedNote)}
	<button
		type="button"
		class="pointer-events-auto grid size-6 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
		aria-label={entry.note.text}
		aria-pressed={reviewStore.selectedId === entry.note.id}
		onclick={() => {
			selectNote(entry);
			openNotes();
		}}
	>
		<span
			class="grid size-5 place-items-center rounded-full border border-[var(--video-editor-text)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] {reviewStore.selectedId ===
			entry.note.id
				? 'ring-2 ring-[var(--video-editor-accent)]'
				: ''}"
		>
			<ThemeIcon role="feedback" class="size-3" />
		</span>
	</button>
{/snippet}

{#if reviewStore.drawing}
	<button
		type="button"
		data-note-drawing
		class="absolute inset-0 z-50 cursor-crosshair touch-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)]"
		aria-label={m.video_editor_note_mark_hint()}
		onpointerdown={(event) => {
			if (start || event.button !== 0) return;
			event.stopPropagation();
			event.currentTarget.setPointerCapture(event.pointerId);
			start = { id: event.pointerId, ...point(event) };
			outline = areaFromPoints(start, start);
		}}
		onpointermove={(event) => {
			if (start?.id === event.pointerId) outline = areaFromPoints(start, point(event));
		}}
		onpointerup={(event) => {
			if (start?.id === event.pointerId) finish(areaFromPoints(start, point(event)));
		}}
		onpointercancel={(event) => {
			if (start?.id === event.pointerId) finish(null);
		}}
		onlostpointercapture={(event) => {
			if (start?.id === event.pointerId) finish(null);
		}}
		onclick={(event) => {
			if (event.detail === 0) finish({ x: 0.5, y: 0.5 });
		}}
	>
		{#if outline}
			{@render mark(outline)}
		{:else}
			<span
				class="pointer-events-none absolute start-1/2 top-2 -translate-x-1/2 rounded bg-[var(--video-editor-panel)] px-2 py-1 text-xs text-[var(--video-editor-text)]"
				>{m.video_editor_note_mark_hint()}</span
			>
		{/if}
	</button>
{:else if nearby.length || reviewStore.draftArea}
	<!-- Below the transform tools. Only the small pins receive pointer events. -->
	<div class="pointer-events-none absolute inset-0 z-[15]">
		{#each nearby as entry (entry.note.id)}
			{@const area = entry.note.area}
			{#if area}
				{#if area.width !== undefined}{@render mark(area)}{/if}
				<div
					class="absolute -translate-1/2"
					style:inset-inline-start={'clamp(12px,' + area.x * 100 + '%,100% - 12px)'}
					style:top={'clamp(12px,' + area.y * 100 + '%,100% - 12px)'}
				>
					{@render pin(entry)}
				</div>
			{/if}
		{/each}
		<div class="absolute start-1 top-1 flex">
			{#each nearby.filter((entry) => !entry.note.area) as entry (entry.note.id)}
				{@render pin(entry)}
			{/each}
		</div>
		{#if reviewStore.draftArea && reviewStore.draftFrame === timelineStore.currentFrame}
			{@render mark(reviewStore.draftArea)}
		{/if}
	</div>
{/if}

<style>
	.spot {
		min-width: 1rem;
		min-height: 1rem;
		translate: -50% -50%;
		border-radius: 50%;
	}
</style>
