<script module lang="ts">
	import { nextKeyboardFrame } from '$lib/video-editor/timeline/keyboard-frame';
</script>

<script lang="ts">
	/**
	 * Color page clip navigator: one full-width row where each clip's tile
	 * spans its duration, with graded thumbnails, index and start time, a
	 * graded dot, marker ticks and a scrubbable playhead. Up and Down move
	 * to the previous or next clip.
	 */
	import { onDestroy, onMount, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import {
		colorGradeTileEffects,
		resolveColorGradeThumbnailTreatment,
		type ColorGradeThumbnailTreatment
	} from '$lib/video-editor/effects/color-grade-thumbnail';
	import { renderColorGradeTile } from '$lib/video-editor/effects/color-grade-tile-renderer';
	import { colorPreviewStore } from '$lib/video-editor/effects/color-preview-store.svelte';
	import type { GpuRenderEffect } from '$lib/video-editor/effects/gpu/compositor';
	import { filmstripCache, type FilmstripFrame } from '$lib/video-editor/media/filmstrip-client';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { ThumbnailUrlCache } from '$lib/video-editor/media/thumbnail-url-cache';
	import type { TimelineItem, TimelineTrack } from '$lib/video-editor/project/types';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '$lib/video-editor/preview/timeline-preview-scrub';
	import { setCurrentFrame } from '$lib/video-editor/timeline/actions/items';
	import { playhead } from '$lib/video-editor/preview/playhead.svelte';
	import { editorCommands } from '$lib/video-editor/commands/registry';
	import { defineEditorCommand } from '$lib/video-editor/commands/types';
	import {
		colorClipStartFrameIndex,
		colorTimelineFrameFromClientX,
		colorTimelineRatio,
		isColorTimelineItem,
		resolveColorTimelineMaxFrame
	} from '$lib/video-editor/timeline/color-mini-timeline';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { readBlob } from '@openpost/editor-shared/workspace';
	import { mediaThumbnailPath } from '@openpost/editor-shared/workspace';
	import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';

	const NAVIGATOR_HEIGHT = 64;
	const LANE_GAP = 2;
	const TAP_SLOP = 4;
	const GRADE_RENDER_DEBOUNCE_MS = 100;

	interface GradeTileRequest {
		itemId: string;
		baseUrl: string | undefined;
		effects: GpuRenderEffect[];
		signature: string;
	}

	let {
		selectedItemIds = [],
		onselectitem = () => undefined
	}: {
		selectedItemIds?: string[];
		onselectitem?: (itemId: string) => void;
	} = $props();

	let root = $state<HTMLElement | null>(null);
	let width = $state(0);

	let thumbnailUrls = $state<Record<string, string>>({});
	const thumbnails = new ThumbnailUrlCache(
		async (id) => {
			const root = getWorkspaceRoot();
			return root ? readBlob(root, mediaThumbnailPath(id)) : null;
		},
		(id, url) => {
			if (url) thumbnailUrls[id] = url;
			else delete thumbnailUrls[id];
		}
	);
	let gradedThumbnailUrls = $state<Record<string, string>>({});
	let gradeGeneration = 0;
	let gradeTimer: ReturnType<typeof setTimeout> | null = null;
	const ownedGradedUrls = new Map<string, { signature: string; url: string }>();
	let startFrames = $state<Record<string, FilmstripFrame[]>>({});
	const filmstripUnsubscribers = new Map<string, () => void>();
	let scrub: {
		pointerId: number;
		rect: DOMRect;
		startClientX: number;
		latestClientX: number;
		animationFrame: number | null;
		/** A press that started on a tile selects it unless it turns into a scrub. */
		tile: TimelineItem | null;
		moved: boolean;
	} | null = null;

	const visualItems = $derived(
		timelineStore.items
			.filter(isColorTimelineItem)
			.toSorted((left, right) => left.from - right.from)
	);
	const visualTracks = $derived.by(() => {
		const trackIds = new Set(visualItems.map((item) => item.trackId));
		return timelineStore.tracks
			.filter((track) => !track.isGroup && trackIds.has(track.id))
			.toSorted((left, right) => left.order - right.order);
	});
	const selectedIds = $derived(new Set(selectedItemIds));
	const indexById = $derived(new Map(visualItems.map((item, index) => [item.id, index])));
	const showTrackBadges = $derived(visualTracks.length > 1);
	const laneHeight = $derived(
		(NAVIGATOR_HEIGHT - LANE_GAP * (visualTracks.length + 1)) / Math.max(1, visualTracks.length)
	);
	const maxFrame = $derived(
		resolveColorTimelineMaxFrame({
			items: timelineStore.items,
			markers: timelineStore.markers,
			inPoint: timelineStore.inPoint,
			outPoint: timelineStore.outPoint,
			fps: timelineStore.fps
		})
	);
	const displayFrame = $derived($timelinePreviewScrub.frame ?? playhead.frame);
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
			const baseUrl = startFrame?.url ?? (item.mediaId ? thumbnailUrls[item.mediaId] : undefined);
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

	function itemsForTrack(track: TimelineTrack): TimelineItem[] {
		return visualItems.filter((item) => item.trackId === track.id);
	}

	function frameRatio(frame: number): number {
		return colorTimelineRatio(frame, maxFrame);
	}

	function formatClock(frame: number): string {
		return formatTimelinePreviewTimecode(frame, timelineStore.fps).slice(0, 8);
	}

	/** Lanes follow the timeline's track order, top to bottom. */
	function laneTop(lane: number): number {
		return LANE_GAP + lane * (laneHeight + LANE_GAP);
	}

	function seekTo(frame: number): void {
		editorSession.pausePlayback();
		timelinePreviewScrub.clear();
		setCurrentFrame(frame);
	}

	/** Select the clip before or after the playhead, as Up and Down do in grading suites. */
	function stepClip(direction: -1 | 1): void {
		const current = visualItems.findLastIndex((item) => item.from <= timelineStore.currentFrame);
		const target = visualItems[direction > 0 ? current + 1 : Math.max(0, current - 1)];
		if (target) seekAndSelect(target);
	}

	function seekAndSelect(item: TimelineItem): void {
		editorSession.pausePlayback();
		timelinePreviewScrub.clear();
		setCurrentFrame(item.from);
		timelineStore._setSelectedMarkerId(null);
		onselectitem(item.id);
	}

	function frameFromClientX(clientX: number): number | null {
		if (!scrub) return null;
		return colorTimelineFrameFromClientX({
			clientX,
			left: scrub.rect.left,
			width: scrub.rect.width,
			labelWidth: 0,
			maxFrame
		});
	}

	function flushScrubPreview(): void {
		if (!scrub) return;
		scrub.animationFrame = null;
		const frame = frameFromClientX(scrub.latestClientX);
		if (frame !== null) timelinePreviewScrub.setFrame(frame);
	}

	function moveScrub(event: PointerEvent): void {
		if (!scrub || event.pointerId !== scrub.pointerId) return;
		scrub.latestClientX = event.clientX;
		if (!scrub.moved && Math.abs(event.clientX - scrub.startClientX) <= TAP_SLOP) return;
		scrub.moved = true;
		if (scrub.animationFrame === null) {
			scrub.animationFrame = requestAnimationFrame(flushScrubPreview);
		}
	}

	function finishScrub(event: PointerEvent): void {
		if (!scrub || event.pointerId !== scrub.pointerId) return;
		const target = event.currentTarget;
		const active = scrub;
		if (active.animationFrame !== null) cancelAnimationFrame(active.animationFrame);
		const frame = frameFromClientX(event.clientX);
		scrub = null;
		if (target instanceof HTMLElement && target.hasPointerCapture(event.pointerId)) {
			target.releasePointerCapture(event.pointerId);
		}
		if (active.tile && !active.moved) seekAndSelect(active.tile);
		else if (frame !== null) setCurrentFrame(frame);
		timelinePreviewScrub.clear();
	}

	function cancelScrub(event?: PointerEvent): void {
		if (event && scrub && event.pointerId !== scrub.pointerId) return;
		if (scrub?.animationFrame !== null && scrub?.animationFrame !== undefined) {
			cancelAnimationFrame(scrub.animationFrame);
		}
		const active = scrub;
		scrub = null;
		if (root && active && root.hasPointerCapture(active.pointerId)) {
			root.releasePointerCapture(active.pointerId);
		}
		timelinePreviewScrub.clear();
	}

	function startScrub(event: PointerEvent, tile: TimelineItem | null = null): void {
		if (event.button !== 0 || scrub || timelineStore.seekLocked || !root) return;
		editorSession.pausePlayback();
		event.preventDefault();
		root.setPointerCapture(event.pointerId);
		scrub = {
			pointerId: event.pointerId,
			rect: root.getBoundingClientRect(),
			startClientX: event.clientX,
			latestClientX: event.clientX,
			animationFrame: null,
			tile,
			moved: tile === null
		};
		if (tile) return;
		const frame = frameFromClientX(event.clientX);
		if (frame !== null) timelinePreviewScrub.setFrame(frame);
	}

	function startTilePress(item: TimelineItem, event: PointerEvent): void {
		event.stopPropagation();
		startScrub(event, item);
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

	function onTimelineKeydown(event: KeyboardEvent): void {
		if (timelineStore.seekLocked) return;
		const frame = nextKeyboardFrame(
			timelineStore.currentFrame,
			event.key,
			event.shiftKey,
			timelineStore.fps,
			maxFrame
		);
		if (frame === null) return;
		event.preventDefault();
		editorSession.pausePlayback();
		setCurrentFrame(Math.min(maxFrame, Math.max(0, frame)));
	}

	function syncClipStartFrames(requests: typeof clipStartRequests): void {
		const activeMediaIds = new Set(requests.map((request) => request.media.id));
		for (const [mediaId, unsubscribe] of filmstripUnsubscribers) {
			if (activeMediaIds.has(mediaId)) continue;
			unsubscribe();
			filmstripUnsubscribers.delete(mediaId);
			delete startFrames[mediaId];
		}
		const requestsByMedia = Map.groupBy(requests, (request) => request.media.id);
		for (const [mediaId, mediaRequests] of requestsByMedia) {
			if (!filmstripUnsubscribers.has(mediaId)) {
				filmstripUnsubscribers.set(
					mediaId,
					filmstripCache.subscribe(mediaId, (filmstrip) => {
						startFrames[mediaId] = filmstrip.frames.map((frame) => ({ ...frame }));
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
		cancelScrub();
		thumbnails.dispose();
		for (const entry of ownedGradedUrls.values()) URL.revokeObjectURL(entry.url);
		ownedGradedUrls.clear();
		for (const unsubscribe of filmstripUnsubscribers.values()) unsubscribe();
		filmstripUnsubscribers.clear();
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	bind:this={root}
	bind:clientWidth={width}
	dir="ltr"
	class="navigator"
	aria-label={m.video_editor_color_clip_navigator()}
	data-color-clip-navigator
	onpointerdown={startScrub}
	onpointermove={moveScrub}
	onpointerup={finishScrub}
	onpointercancel={cancelScrub}
>
	{#if visualItems.length === 0}
		<p class="empty">{m.video_editor_no_media()}</p>
	{/if}
	{#each visualTracks as track, lane (track.id)}
		{@const top = laneTop(lane)}
		{#each itemsForTrack(track) as item (item.id)}
			{@const index = indexById.get(item.id) ?? 0}
			{@const grade = gradeTileByItem[item.id]}
			{@const treatment = gradeTreatmentByItem.get(item.id)}
			{@const gradedUrl = draftItemIds.has(item.id) ? undefined : gradedThumbnailUrls[item.id]}
			{@const widthPx = Math.max(
				6,
				colorTimelineRatio(item.durationInFrames, maxFrame) * width - 2
			)}
			<button
				type="button"
				class="tile"
				data-selected={selectedIds.has(item.id)}
				style:left="{frameRatio(item.from) * width + 1}px"
				style:width="{widthPx}px"
				style:top="{top}px"
				style:height="{laneHeight}px"
				aria-pressed={selectedIds.has(item.id)}
				aria-label={m.video_editor_color_clip_tile({
					index: index + 1,
					name: item.label,
					time: formatClock(item.from)
				})}
				title={item.label}
				onpointerdown={(event) => startTilePress(item, event)}
				ondblclick={() => seekTo(item.from + Math.floor(item.durationInFrames / 2))}
				onclick={(event) => {
					if (event.detail === 0) seekAndSelect(item);
				}}
				data-color-film-tile={item.id}
			>
				{#if item.mediaId && (gradedUrl || grade?.baseUrl)}
					<img
						src={gradedUrl ?? grade?.baseUrl}
						alt=""
						class="tile-image"
						style:filter={!gradedUrl && treatment?.hasGrade ? treatment.filter : undefined}
						data-grade-source={gradedUrl ? 'gpu' : treatment?.hasGrade ? 'css' : undefined}
					/>
				{/if}
				{#if !gradedUrl && treatment?.overlayBackground}
					<span
						class="tile-overlay"
						style:background={treatment.overlayBackground}
						data-color-grade-overlay
					></span>
				{/if}
				{#if widthPx >= 56}
					<span class="tile-label">
						<span class="tile-index">{String(index + 1).padStart(2, '0')}</span>
						{#if widthPx >= 104}<span class="tile-time">{formatClock(item.from)}</span>{/if}
						{#if showTrackBadges && widthPx >= 132}<span class="tile-track">{track.name}</span>{/if}
					</span>
				{/if}
				{#if treatment?.hasGrade}
					<span
						class="graded-dot"
						role="img"
						aria-label={m.video_editor_color_clip_graded()}
						data-color-grade-indicator
					></span>
				{/if}
			</button>
		{/each}
	{/each}
	{#each timelineStore.markers as marker (marker.id)}
		<span
			class="marker"
			style:left="{frameRatio(marker.frame) * width}px"
			style:background={marker.color}
			title={marker.label}
			data-color-timeline-marker={marker.id}
		></span>
	{/each}
	<div
		class="playhead"
		style:transform="translateX({frameRatio(displayFrame) * width}px)"
		role="slider"
		tabindex="0"
		aria-label={m.video_editor_playhead()}
		aria-valuemin="0"
		aria-valuemax={maxFrame}
		aria-valuenow={Math.min(maxFrame, Math.max(0, displayFrame))}
		aria-valuetext={formatTimelinePreviewTimecode(displayFrame, timelineStore.fps)}
		aria-disabled={timelineStore.seekLocked}
		onkeydown={onTimelineKeydown}
		data-color-timeline-playhead
	>
		<span class="playhead-line"></span>
		<span class="playhead-head"></span>
	</div>
</section>

<style>
	.navigator {
		position: relative;
		height: 4rem;
		flex-shrink: 0;
		overflow: hidden;
		cursor: ew-resize;
		touch-action: none;
		border-bottom: 1px solid var(--video-editor-border);
		background: var(--video-editor-lane);
	}
	.empty {
		display: grid;
		height: 100%;
		place-items: center;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.tile {
		position: absolute;
		overflow: hidden;
		border-radius: 0.25rem;
		border: 1px solid var(--video-editor-border);
		background: var(--video-editor-clip-video);
		text-align: start;
		cursor: pointer;
	}
	.tile:hover {
		border-color: var(--video-editor-focus-border);
	}
	.tile[data-selected='true'] {
		z-index: 1;
		border-color: var(--video-editor-accent);
		box-shadow: 0 0 0 1px var(--video-editor-accent);
	}
	.tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.tile-image {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.tile-overlay {
		position: absolute;
		inset: 0;
		pointer-events: none;
		mix-blend-mode: color;
	}
	.tile-label {
		position: absolute;
		inset-inline: 0;
		top: 0;
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.125rem 0.25rem 0.375rem;
		background: linear-gradient(var(--video-editor-overlay), transparent);
		color: var(--video-editor-overlay-text);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		line-height: 1.1;
		white-space: nowrap;
	}
	.tile-index {
		font-weight: 600;
	}
	.tile-track {
		margin-inline-start: auto;
		color: var(--video-editor-overlay-muted);
	}
	.graded-dot {
		position: absolute;
		inset-inline-end: 0.25rem;
		bottom: 0.25rem;
		width: 0.4375rem;
		height: 0.4375rem;
		border-radius: 999px;
		border: 1px solid var(--video-editor-keyframe-outline);
		background: var(--video-editor-accent);
	}
	.marker {
		position: absolute;
		top: 0;
		z-index: 2;
		width: 2px;
		height: 0.5rem;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.playhead {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 3;
		width: 0.75rem;
		margin-left: -0.375rem;
		outline: none;
	}
	.playhead:focus-visible .playhead-head {
		box-shadow: 0 0 0 2px var(--video-editor-focus);
	}
	.playhead-line {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 1px;
		background: var(--video-editor-playhead);
	}
	.playhead-head {
		position: absolute;
		top: -0.25rem;
		left: 50%;
		width: 0.625rem;
		height: 0.625rem;
		transform: translateX(-50%) rotate(45deg);
		border-radius: 0.125rem;
		background: var(--video-editor-playhead);
	}
</style>
