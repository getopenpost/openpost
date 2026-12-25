<script lang="ts">
	/**
	 * Color page clip navigator: one row of graded 16:9 thumbnails in timeline
	 * order, each with its number, start time and a graded dot. Click selects a
	 * clip and moves the playhead to it; Shift-click selects a run of clips and
	 * Cmd or Ctrl-click adds or removes one, so a look or a pasted grade reaches
	 * every selected clip at once. Up and Down move to the previous or next clip.
	 */
	import { Tip } from '@openpost/ui/components/tooltip';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		colorGradeTileEffects,
		resolveColorGradeThumbnailTreatment,
		type ColorGradeThumbnailTreatment
	} from '#lib/video-editor/effects/color-grade-thumbnail.ts';
	import { renderColorGradeTile } from '#lib/video-editor/effects/color-grade-tile-renderer.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import type { GpuRenderEffect } from '#lib/video-editor/effects/gpu/compositor.ts';
	import { filmstripCache, type FilmstripFrame } from '#lib/video-editor/media/filmstrip-client.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { ThumbnailUrlCache } from '#lib/video-editor/media/thumbnail-url-cache.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import {
		colorClipStartFrameIndex,
		isColorTimelineItem
	} from '#lib/video-editor/timeline/color-mini-timeline.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { loadMediaThumbnail } from '#lib/video-editor/media/media-thumbnail-source.ts';

	const GRADE_RENDER_DEBOUNCE_MS = 100;

	interface GradeTileRequest {
		itemId: string;
		baseUrl: string | undefined;
		effects: GpuRenderEffect[];
		signature: string;
	}

	let {
		selectedItemIds = [],
		onselectitems = () => undefined
	}: {
		selectedItemIds?: string[];
		/** The clips to grade, and the one the controls read from. */
		onselectitems?: (itemIds: string[], primaryId: string) => void;
	} = $props();

	let strip = $state<HTMLElement | null>(null);
	/** Where a Shift-click range starts. */
	let anchorId: string | null = null;

	let thumbnailUrls = $state<Record<string, string>>({});
	const thumbnails = new ThumbnailUrlCache(loadMediaThumbnail, (id, url) => {
		if (url) thumbnailUrls[id] = url;
		else delete thumbnailUrls[id];
	});
	/** Freshly read frames have a picture but no address yet; the row needs one for its images. */
	const bitmapUrls = new WeakMap<ImageBitmap, string>();
	function frameUrl(frame: FilmstripFrame | null | undefined): string | undefined {
		if (frame?.url) return frame.url;
		const bitmap = frame?.bitmap;
		// A closed bitmap has no width.
		if (!bitmap?.width) return undefined;
		let url = bitmapUrls.get(bitmap);
		if (!url) {
			const canvas = document.createElement('canvas');
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
			url = canvas.toDataURL('image/jpeg', 0.8);
			bitmapUrls.set(bitmap, url);
		}
		return url;
	}
	let gradedThumbnailUrls = $state<Record<string, string>>({});
	let gradeGeneration = 0;
	let gradeTimer: ReturnType<typeof setTimeout> | null = null;
	const ownedGradedUrls = new Map<string, { signature: string; url: string }>();
	let startFrames = $state.raw<Record<string, FilmstripFrame[]>>({});
	const filmstripUnsubscribers = new Map<string, () => void>();
	const visualItems = $derived(
		timelineStore.items
			.filter(isColorTimelineItem)
			.toSorted((left, right) => left.from - right.from)
	);
	const selectedIds = $derived(new Set(selectedItemIds));
	const indexById = $derived(new Map(visualItems.map((item, index) => [item.id, index])));
	/** The clip under the playhead, marked so the row shows where the viewer is. */
	const playheadItemId = $derived.by(() => {
		const frame = playhead.frame;
		return (
			visualItems.findLast(
				(item) => item.from <= frame && frame < item.from + item.durationInFrames
			)?.id ?? null
		);
	});
	const clipStartRequests = $derived(
		visualItems.flatMap((item) => {
			if (item.type !== 'video' || !item.mediaId) return [];
			const media = mediaPool.get(item.mediaId);
			if (!media) return [];
			return [
				{
					itemId: item.id,
					media,
					index: colorClipStartFrameIndex({
						sourceStart: item.sourceStart,
						sourceDuration: item.sourceDuration,
						sourceFps: item.sourceFps,
						mediaDuration: media.duration,
						mediaFps: media.fps
					})
				}
			];
		})
	);
	// Baked GPU tiles follow committed grades only. A draft (wheel or slider
	// drag) previews through the cheap CSS treatment until it is committed.
	const gradeTileRequests = $derived.by(() =>
		visualItems.map((item): GradeTileRequest => {
			const gpuEffects = colorGradeTileEffects(item.effects ?? []);
			const clipStart = clipStartRequests.find((request) => request.itemId === item.id);
			const frames = clipStart ? startFrames[clipStart.media.id] : undefined;
			const startFrame = clipStart
				? frames?.reduce<FilmstripFrame | null>((nearest, frame) => {
						if (!nearest) return frame;
						return Math.abs(frame.index - clipStart.index) <
							Math.abs(nearest.index - clipStart.index)
							? frame
							: nearest;
					}, null)
				: null;
			const baseUrl =
				frameUrl(startFrame) ?? (item.mediaId ? thumbnailUrls[item.mediaId] : undefined);
			return {
				itemId: item.id,
				baseUrl,
				effects: gpuEffects,
				signature: `${baseUrl ?? ''}|${JSON.stringify(gpuEffects)}`
			};
		})
	);
	const gradeTileByItem = $derived(
		Object.fromEntries(gradeTileRequests.map((request) => [request.itemId, request]))
	);
	const gradeTreatmentByItem = $derived.by(() => {
		void colorPreviewStore.effectDraft;
		return new Map<string, ColorGradeThumbnailTreatment>(
			visualItems.map((item) => [
				item.id,
				resolveColorGradeThumbnailTreatment(
					colorPreviewStore.applyEffectDraft(item.id, item.effects ?? [])
				)
			])
		);
	});
	const draftItemIds = $derived(new Set(colorPreviewStore.effectDraft?.itemIds ?? []));

	function formatClock(frame: number): string {
		return formatTimelinePreviewTimecode(frame, timelineStore.fps).slice(0, 8);
	}

	/** Select the clip before or after the playhead, as Up and Down do in grading suites. */
	function stepClip(direction: -1 | 1): void {
		const current = visualItems.findLastIndex((item) => item.from <= timelineStore.currentFrame);
		const target = visualItems[direction > 0 ? current + 1 : Math.max(0, current - 1)];
		if (target) choose(target, { range: false, toggle: false });
	}

	function choose(item: TimelineItem, modifiers: { range: boolean; toggle: boolean }): void {
		let ids: string[];
		if (modifiers.range && anchorId && indexById.has(anchorId)) {
			const from = indexById.get(anchorId)!;
			const to = indexById.get(item.id)!;
			ids = visualItems
				.slice(Math.min(from, to), Math.max(from, to) + 1)
				.map((candidate) => candidate.id);
		} else if (modifiers.toggle) {
			ids = selectedIds.has(item.id)
				? selectedItemIds.filter((id) => id !== item.id)
				: [...selectedItemIds, item.id];
			anchorId = item.id;
		} else {
			ids = [item.id];
			anchorId = item.id;
		}
		if (ids.length === 0) return;
		const primary = ids.includes(item.id) ? item.id : ids[0]!;
		if (!modifiers.range && !modifiers.toggle) {
			editorSession.pausePlayback();
			timelinePreviewScrub.clear();
			setCurrentFrame(item.from);
		}
		timelineStore._setSelectedMarkerId(null);
		onselectitems(ids, primary);
		strip
			?.querySelector(`[data-color-film-tile="${CSS.escape(item.id)}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	onMount(() =>
		editorCommands.register(
			[
				defineEditorCommand({
					id: 'color.navigateClips',
					label: m.video_editor_color_clip_navigator,
					scope: 'timeline',
					shortcuts: ['PREVIOUS_SNAP_POINT', 'NEXT_SNAP_POINT'],
					run: (ctx) => {
						stepClip(ctx.shortcut === 'PREVIOUS_SNAP_POINT' ? -1 : 1);
						return { ok: true };
					}
				})
			],
			{ surface: { scope: 'timeline', isActive: () => true } }
		)
	);

	function syncClipStartFrames(requests: typeof clipStartRequests): void {
		const activeMediaIds = new Set(requests.map((request) => request.media.id));
		for (const [mediaId, unsubscribe] of filmstripUnsubscribers) {
			if (activeMediaIds.has(mediaId)) continue;
			unsubscribe();
			filmstripUnsubscribers.delete(mediaId);
			const { [mediaId]: _gone, ...rest } = startFrames;
			startFrames = rest;
		}
		const requestsByMedia = Map.groupBy(requests, (request) => request.media.id);
		for (const [mediaId, mediaRequests] of requestsByMedia) {
			if (!filmstripUnsubscribers.has(mediaId)) {
				filmstripUnsubscribers.set(
					mediaId,
					filmstripCache.subscribe(mediaId, (filmstrip) => {
						startFrames = {
							...startFrames,
							[mediaId]: filmstrip.frames.filter((frame) => frame.url || frame.bitmap)
						};
					})
				);
			}
			const media = mediaRequests[0]?.media;
			if (!media) continue;
			const indices = [...new Set(mediaRequests.map((request) => request.index))];
			void filmstripCache
				.getFilmstrip(media, {
					targetFrameIndices: indices,
					priorityRange: {
						startIndex: Math.min(...indices),
						endIndex: Math.max(...indices) + 1
					}
				})
				.catch(() => undefined);
		}
	}

	function publishGradedUrls(): void {
		gradedThumbnailUrls = Object.fromEntries(
			[...ownedGradedUrls].map(([itemId, entry]) => [itemId, entry.url])
		);
	}

	async function renderGradedThumbnails(
		requests: readonly GradeTileRequest[],
		generation: number
	): Promise<void> {
		await Promise.all(
			requests.map(async (request) => {
				if (!request.baseUrl || request.effects.length === 0) return;
				if (ownedGradedUrls.get(request.itemId)?.signature === request.signature) return;
				const blob = await renderColorGradeTile(request.baseUrl, request.effects);
				if (!blob) return;
				const url = URL.createObjectURL(blob);
				const current = gradeTileRequests.find((entry) => entry.itemId === request.itemId);
				if (generation !== gradeGeneration || current?.signature !== request.signature) {
					URL.revokeObjectURL(url);
					return;
				}
				const previous = ownedGradedUrls.get(request.itemId);
				if (previous) URL.revokeObjectURL(previous.url);
				ownedGradedUrls.set(request.itemId, { signature: request.signature, url });
			})
		);
		if (generation === gradeGeneration) publishGradedUrls();
	}

	function scheduleGradedThumbnails(requests: readonly GradeTileRequest[]): void {
		const generation = ++gradeGeneration;
		if (gradeTimer) clearTimeout(gradeTimer);
		gradeTimer = null;
		const currentSignatures = new Map(
			requests.map((request) => [request.itemId, request.signature])
		);
		for (const [itemId, entry] of ownedGradedUrls) {
			if (currentSignatures.get(itemId) === entry.signature) continue;
			URL.revokeObjectURL(entry.url);
			ownedGradedUrls.delete(itemId);
		}
		publishGradedUrls();
		if (!requests.some((request) => request.baseUrl && request.effects.length > 0)) return;
		gradeTimer = setTimeout(() => {
			gradeTimer = null;
			void renderGradedThumbnails(requests, generation);
		}, GRADE_RENDER_DEBOUNCE_MS);
	}

	$effect(() => {
		const revision = mediaPool.thumbnailRevision;
		const mediaIds = Array.from(
			new Set(visualItems.map((item) => item.mediaId).filter((id): id is string => Boolean(id)))
		);
		untrack(() => thumbnails.sync(mediaIds, revision));
	});

	$effect(() => {
		const requests = clipStartRequests;
		untrack(() => syncClipStartFrames(requests));
	});

	$effect(() => {
		const requests = gradeTileRequests;
		untrack(() => scheduleGradedThumbnails(requests));
	});

	onDestroy(() => {
		gradeGeneration += 1;
		if (gradeTimer) clearTimeout(gradeTimer);
		thumbnails.dispose();
		for (const entry of ownedGradedUrls.values()) URL.revokeObjectURL(entry.url);
		ownedGradedUrls.clear();
		for (const unsubscribe of filmstripUnsubscribers.values()) unsubscribe();
		filmstripUnsubscribers.clear();
	});
</script>

<section
	class="navigator"
	aria-label={m.video_editor_color_clip_navigator()}
	data-color-clip-navigator
>
	{#if visualItems.length === 0}
		<p class="empty">{m.video_editor_no_media()}</p>
	{:else}
		<div
			bind:this={strip}
			class="strip"
			role="listbox"
			aria-multiselectable="true"
			aria-label={m.video_editor_color_clip_navigator()}
		>
			{#each visualItems as item, index (item.id)}
				{@const grade = gradeTileByItem[item.id]}
				{@const treatment = gradeTreatmentByItem.get(item.id)}
				{@const gradedUrl = draftItemIds.has(item.id) ? undefined : gradedThumbnailUrls[item.id]}
				<Tip label={item.label} hint={m.video_editor_color_clip_tile_select_hint()}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							role="option"
							class="tile"
							data-selected={selectedIds.has(item.id)}
							data-playhead={playheadItemId === item.id}
							aria-selected={selectedIds.has(item.id)}
							aria-label={m.video_editor_color_clip_tile({
								index: index + 1,
								name: item.label,
								time: formatClock(item.from)
							})}
							onclick={(event) =>
								choose(item, { range: event.shiftKey, toggle: event.metaKey || event.ctrlKey })}
							data-color-film-tile={item.id}
						>
							<span class="thumb">
								{#if item.mediaId && (gradedUrl || grade?.baseUrl)}
									<img
										src={gradedUrl ?? grade?.baseUrl}
										alt=""
										class="thumb-image"
										style:filter={!gradedUrl && treatment?.hasGrade ? treatment.filter : undefined}
										data-grade-source={gradedUrl ? 'gpu' : treatment?.hasGrade ? 'css' : undefined}
									/>
								{/if}
								{#if !gradedUrl && treatment?.overlayBackground}
									<span
										class="thumb-overlay"
										style:background={treatment.overlayBackground}
										data-color-grade-overlay
									></span>
								{/if}
								{#if treatment?.hasGrade}
									<span
										class="graded-dot"
										role="img"
										aria-label={m.video_editor_color_clip_graded()}
										data-color-grade-indicator
									></span>
								{/if}
							</span>
							<span class="caption">
								<span class="index">{String(index + 1).padStart(2, '0')}</span>
								<span class="time">{formatClock(item.from)}</span>
							</span>
						</button>
					{/snippet}
				</Tip>
			{/each}
		</div>
	{/if}
</section>

<style>
	.navigator {
		flex-shrink: 0;
		border-bottom: 1px solid var(--video-editor-border);
		background: var(--video-editor-lane);
	}
	.empty {
		display: grid;
		height: 4.5rem;
		place-items: center;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.strip {
		display: flex;
		gap: 0.375rem;
		overflow-x: auto;
		padding: 0.375rem 0.5rem;
		scrollbar-width: thin;
	}
	.tile {
		display: flex;
		flex: none;
		width: 6.5rem;
		flex-direction: column;
		gap: 0.1875rem;
		border-radius: 0.3125rem;
		padding: 0.1875rem;
		text-align: start;
		cursor: pointer;
	}
	.tile:hover .thumb {
		border-color: var(--video-editor-focus-border);
	}
	.tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.tile[data-selected='true'] {
		background: var(--video-editor-selection);
	}
	.tile[data-selected='true'] .thumb {
		border-color: var(--video-editor-accent);
		box-shadow: 0 0 0 1px var(--video-editor-accent);
	}
	.thumb {
		position: relative;
		overflow: hidden;
		aspect-ratio: 16 / 9;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.25rem;
		background: var(--video-editor-clip-video);
	}
	.tile[data-playhead='true'] .thumb::after {
		position: absolute;
		inset-inline: 0;
		bottom: 0;
		height: 2px;
		background: var(--video-editor-playhead);
		content: '';
	}
	.thumb-image {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.thumb-overlay {
		position: absolute;
		inset: 0;
		pointer-events: none;
		mix-blend-mode: color;
	}
	.graded-dot {
		position: absolute;
		inset-inline-end: 0.25rem;
		top: 0.25rem;
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 999px;
		border: 1px solid var(--video-editor-keyframe-outline);
		background: var(--video-editor-accent);
	}
	.caption {
		display: flex;
		min-width: 0;
		align-items: baseline;
		gap: 0.375rem;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		line-height: 1rem;
		white-space: nowrap;
	}
	.index {
		font-weight: 600;
		color: var(--video-editor-text);
	}
	.time {
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--video-editor-muted);
	}
</style>
