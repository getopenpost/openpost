<!--
	Timeline panel: ruler, markers, tracks, clips with audio waveform strips,
	playhead, drag move/trim, and zoom. Waveform rendering ported from
	FreeCut (MIT).
-->
<script module lang="ts">
	/**
	 * Scroll-path guards for the timeline viewport. The scroll container fires
	 * scroll events for vertical movement too, and IntersectionObserver batches
	 * often resolve with no membership change; both used to invalidate the full
	 * waveform/filmstrip/render pipeline on every event. These pure predicates
	 * let the handlers skip the state write (and every downstream effect) when
	 * nothing the pipeline reads actually changed.
	 */
	export interface TimelineViewportState {
		scrollLeft: number;
		width: number;
	}

	export function hasTimelineViewportChanged(
		previous: TimelineViewportState,
		scrollLeft: number,
		width: number
	): boolean {
		return previous.scrollLeft !== scrollLeft || previous.width !== width;
	}

	import { nextKeyboardFrame } from '#lib/video-editor/timeline/keyboard-frame.ts';
</script>

<script lang="ts">
	import { watchDragInterruption } from '../timeline/drag-interruption';
	import { LazyPanel } from '#lib/components/editor-density/index.ts';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import {
		addMarker,
		canCloseAllGapsOnTrack,
		canCloseGapAtPosition,
		closeAllGapsOnTrack,
		setCurrentFrame,
		splitItemsAtFrame
	} from '#lib/video-editor/timeline/actions/items.ts';
	import { findTrackGapAtFrame } from '#lib/video-editor/timeline/gap-closing.ts';
	import {
		DEFAULT_MARKER_COLOR,
		MARKER_PRESET_COLORS
	} from '#lib/video-editor/timeline/markers.ts';
	import { shuttleScrubResume } from '#lib/video-editor/preview/shuttle-scrub-resume.svelte.ts';
	import {
		TIMELINE_ZOOM_STEP,
		anchoredTimelineScrollLeft,
		centeredTimelineScrollLeft,
		clampTimelineZoom,
		cursorZoomAnchor,
		playheadZoomAnchor,
		timelinePixelsPerFrame,
		timelineSliderToZoom,
		timelineZoomToFit,
		timelineZoomToSlider,
		type TimelineZoomAnchor
	} from '#lib/video-editor/timeline/zoom.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { emitEditorSound } from '#lib/video-editor/sounds/editor-sounds.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { keyframeSheet } from '#lib/video-editor/timeline/stores/keyframe-sheet-store.svelte.ts';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import { shortcutCommandLabels } from '#lib/video-editor/commands/shortcut-labels.ts';
	import { FILMSTRIP_OVERSCAN_PX, TimelineMediaTiles } from './timeline-media-tiles.svelte';
	import { TimelineMarkerControls } from './timeline-markers.svelte';
	import { TimelineAudioVolume } from './timeline-audio-volume.svelte';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { keyframeFramesForItem } from '#lib/video-editor/timeline/actions/keyframe-cuts.ts';
	import { createTimelineAudioSkimController } from '#lib/video-editor/audio/audio-skim-controller.svelte.ts';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import {
		MAX_TRACK_HEIGHT,
		MIN_TRACK_HEIGHT,
		clampTrackHeight,
		formatTrackHeightText,
		nextTrackHeightKeyboard,
		resetTrackHeightsInList,
		resizeAllTracksInList,
		resizeTrackInList
	} from '#lib/video-editor/timeline/track-resize.ts';
	import { Input } from '@openpost/ui/components/input';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { keyframeClearOptions } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import type { KeyframeClearProperty } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import type {
		KeyframeProperty,
		TimelineItem,
		TimelineTrack,
		TimelineTransition
	} from '#lib/video-editor/project/types.ts';
	import { getAnimatablePropertiesForItem } from '#lib/video-editor/timeline/animated-properties.ts';
	import { editorPropertyLabel } from '#lib/video-editor/timeline/keyframe-editor.ts';
	import { pathVertexSelectionStore } from '#lib/video-editor/timeline/stores/path-vertex-selection-store.svelte.ts';
	import { visiblePathVertexProperties } from '#lib/video-editor/timeline/path-vertex-visibility.ts';
	import { effectPropertyLabel } from '#lib/video-editor/effects/effect-keyframes.ts';
	import { canJoinMultipleItems } from '#lib/video-editor/timeline/join-items.ts';
	import {
		isRateStretchableType,
		planLinkedMoveGesture,
		planLinkedSlipGesture,
		planRateStretchGesture,
		planRippleTrimGesture,
		planRollingTrimGesture,
		planSlideGesture,
		planTrimGesture
	} from '#lib/video-editor/timeline/edit-gesture.ts';
	import { applyRateStretchFromBaseline } from '#lib/video-editor/timeline/actions/speed-change.ts';
	import {
		buildBaselineMap,
		editPreviewStore
	} from '#lib/video-editor/preview/edit-preview-store.svelte.ts';
	import { canvasThemeVersion, forcedTextColor } from '#lib/video-editor/timeline/canvas-theme.ts';
	import {
		buildSnapTargets,
		calculateAdaptiveSnapThreshold,
		calculateMoveSnap,
		sortSnapTargets,
		timelineNavigationSnapPoints,
		type SnapTarget
	} from '#lib/video-editor/timeline/snapping.ts';
	import {
		createTrackPushGesturePlan,
		resolveTrackPush,
		trackPushGapBefore,
		trackPushGapsByItemId,
		type TrackPushGesturePlan
	} from '#lib/video-editor/timeline/track-push.ts';
	import {
		DENSE_TIMELINE_TRACK_ITEM_THRESHOLD,
		buildTimelineDensityBuckets,
		buildTimelineItemRangeIndex,
		buildTimelineTrackRenderPlan,
		queryTimelineItemRange,
		timelineCullRange,
		type TimelineItemRangeIndex,
		type TimelineTrackRenderPlan
	} from '#lib/video-editor/timeline/timeline-viewport.ts';
	import {
		captureSnapshot,
		restoreSnapshot,
		snapshotsEqual
	} from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
	import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { itemClipboardStore } from '#lib/video-editor/timeline/stores/item-clipboard-store.svelte.ts';
	import type { TimelineSnapshot } from '#lib/video-editor/timeline/commands/types.ts';
	import {
		pruneInvalidTransitions,
		pruneOrphanedTransitions,
		removeTransition,
		transitionsStore,
		updateTransition
	} from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import {
		getMaxTransitionDuration,
		resolveTransitionWindow
	} from '#lib/video-editor/timeline/transition-planner.ts';
	import { localizedTransitionLabel } from '#lib/video-editor/transitions/labels.ts';
	import {
		moveTrack,
		removeTrackGroupWithContents,
		removeEmptyTracks,
		canCreateTrackGroup,
		toggleTrackGroupCollapsed,
		ungroupTracks
	} from '#lib/video-editor/timeline/actions/tracks.ts';
	import { emptyTrackIdsForRemoval } from '#lib/video-editor/timeline/track-removal.ts';
	import {
		effectiveMediaTracks,
		effectiveTrackState,
		isTrackEffectivelyLocked,
		isTrackGroup,
		mediaTracks,
		trackBadges,
		trackChildren,
		visibleTrackRows
	} from '#lib/video-editor/timeline/utils/track-groups.ts';
	import TimelineTrackHeader from './timeline-track-header.svelte';
	import TimelineToolbar from './timeline-toolbar.svelte';
	import TimelineClip, { type ClipDragKind, type ClipTrimContext } from './timeline-clip.svelte';
	import {
		timelineTool,
		type TimelineTool
	} from '#lib/video-editor/timeline/stores/timeline-tool-store.svelte.ts';
	import { trackTargets } from '#lib/video-editor/timeline/stores/track-target-store.svelte.ts';
	import { trackClipCount } from '#lib/video-editor/commands/track-commands.ts';
	import { createTrackReorder } from './timeline-track-reorder.svelte';
	import { createTimelineDropTargets } from './timeline-drop-targets.svelte';
	import TimelineTrackDropPreviews from './timeline-track-drop-previews.svelte';
	import TimelineItemContextMenu from './timeline-item-context-menu.svelte';
	import TimelineDensityOverview from './timeline-density-overview.svelte';
	import TimelineNavigator from './timeline-navigator.svelte';
	import AudioMixerPanel from './audio-mixer-panel.svelte';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import BentoLayoutDialog from './bento-layout-dialog.svelte';
	import ClearKeyframesDialog from './clear-keyframes-dialog.svelte';
	import { eligibleBentoItemIds } from '#lib/video-editor/timeline/actions/bento-layout.ts';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import { reviewStore, type PlacedNote } from '../review/review-store.svelte';
	import { selectNote } from '../review/review-actions';
	import TimelineVoiceoverOverlay from './timeline-voiceover-overlay.svelte';
	import {
		canLinkSelection,
		expandSelectionWithLinkedItems,
		getLinkedSyncOffsetsById,
		getSynchronizedLinkedSelection
	} from '#lib/video-editor/timeline/utils/linked-items.ts';
	import { formatLinkedSyncOffset } from '#lib/video-editor/timeline/linked-sync-display.ts';
	import { updateTimelineItemSelection } from '#lib/video-editor/timeline/selection.ts';
	import { clearEffectDragData } from '#lib/video-editor/timeline/effect-drop.ts';
	import {
		consolidateCaptionItems,
		type CaptionConsolidationOptions
	} from '#lib/video-editor/timeline/actions/captions.ts';
	import { clearActiveMediaDrag } from '#lib/video-editor/media/media-drag.ts';
	import { mediaPlacement } from '#lib/video-editor/media/media-placement.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { showToast } from '#lib/toast.ts';
	let {
		openNotes,
		onedit,
		ontransitionbreak = () => {},
		onmixerlayoutchange = () => {},
		mixerMaximum = 420,
		freezeFramePending = false,
		sceneScanPending = false,
		transcriptionPendingItemIds = [],
		canvasWidth = 1920,
		canvasHeight = 1080,
		projectId = null,
		importProjectAsset
	}: {
		openNotes?: () => void;
		onedit: () => void;
		ontransitionbreak?: (count: number) => void;
		onmixerlayoutchange?: (open: boolean, height: number) => void;
		mixerMaximum?: number;
		freezeFramePending?: boolean;
		sceneScanPending?: boolean;
		transcriptionPendingItemIds?: readonly string[];
		canvasWidth?: number;
		canvasHeight?: number;
		projectId?: string | null;
		importProjectAsset?: ProjectAssetImporter;
	} = $props();
	let scrollContainer = $state<HTMLDivElement | null>(null);
	const trackReorder = createTrackReorder(
		() => scrollContainer,
		() => onedit()
	);
	let timelineViewport = $state({ scrollLeft: 0, width: 0 });
	let timelineViewportAnimationFrame: number | null = null;
	let scrollContainerLeft = 0;
	let scrollContainerTop = 0;
	let selectedTrackIds = $state.raw<string[]>([]);
	type TimelineContextTarget =
		| { kind: 'items'; itemIds: string[]; primaryId: string }
		| { kind: 'transition'; transitionId: string }
		| { kind: 'marker'; markerId: string }
		| { kind: 'space'; frame: number; trackId: string | null };
	let timelineContextTarget = $state<TimelineContextTarget | null>(null);
	let deleteGroupTarget = $state<{
		id: string;
		name: string;
		trackCount: number;
	} | null>(null);
	let deleteGroupDialogOpen = $state(false);
	let bentoLayoutOpen = $state(false);
	let repeatOpen = $state(false);
	let clearKeyframesDialogOpen = $state(false);
	let mixerOpen = $state(false);
	let mixerHeight = $state(editorSettings.audioMixerHeight);
	let panelHeight = $state(0);
	let lastTimelinePointerScreenX: number | null = null;
	let queuedTimelineZoom: { level: number; scrollLeft: number } | null = null;
	let timelineZoomAnimationFrame: number | null = null;
	let hoverPreviewAnimationFrame: number | null = null;
	let pendingHoverPreviewClientX: number | null = null;
	// Touch targets leave no room for a track name at 168px; tablets get a wider header.
	const TRACK_HEADER_WIDTH = matchMedia('(pointer: coarse) and (min-width: 768px)').matches
		? 200
		: 168;
	const audioSkimController = createTimelineAudioSkimController();
	const tiles = new TimelineMediaTiles({
		viewport: () => timelineViewport,
		pxPerFrame: () => pxPerFrame,
		fps: () => fps,
		visibleItemIds: () => visibleTimelineItemIds,
		frameToPx: (frame: number) => frameToPx(frame),
		headerWidth: TRACK_HEADER_WIDTH,
		isFrozen: () => timelineIndexesFrozen
	});
	const markers = new TimelineMarkerControls({
		onClearSelection: () => {
			editorSelection.itemId = null;
			editorSelection.itemIds = [];
			editorSelection.transitionId = null;
		},
		setCurrentFrame: (frame: number) => setCurrentFrame(frame),
		frameFromClientX: (clientX: number) => frameFromClientX(clientX),
		clearHoverPreview: () => clearHoverPreview(),
		onedit: () => onedit()
	});
	const selectedMarker = $derived(markers.selectedMarker);
	$effect(() => markers.syncDraft());
	const audio = new TimelineAudioVolume({
		isEditToolActive: () => activeEditTool !== null,
		onedit: () => onedit()
	});
	let audioSkimStopTimer: ReturnType<typeof setTimeout> | null = null;
	let rulerScrub: {
		note?: { entry: PlacedNote; startX: number };
		pointerId: number;
		latestClientX: number;
		animationFrame: number | null;
	} | null = null;

	function toggleMixer(): void {
		mixerOpen = !mixerOpen;
		onmixerlayoutchange(mixerOpen, mixerHeight);
	}

	function resizeMixer(value: number): void {
		mixerHeight = value;
		onmixerlayoutchange(true, value);
	}

	$effect(() => {
		const minimum = Math.min(160, mixerMaximum);
		const next = Math.max(minimum, Math.min(mixerHeight, mixerMaximum));
		if (next === mixerHeight) return;
		mixerHeight = next;
		if (mixerOpen) onmixerlayoutchange(true, next);
	});
	let trackHeightResize: {
		pointerId: number;
		trackId: string;
		startY: number;
		startHeight: number;
		applyToAll: boolean;
		beforeSnapshot: TimelineSnapshot;
		changed: boolean;
		bodyCursor: string;
		bodyUserSelect: string;
	} | null = null;

	$effect(() => {
		const offPlay = editorSession.clock.on('play', clearHoverPreview);
		const offFrameChange = editorSession.clock.on('framechange', clearHoverPreview);
		return () => {
			offPlay();
			offFrameChange();
		};
	});

	$effect(() => {
		if (!editorSelection.itemId) {
			editorSelection.itemIds = [];
			return;
		}
		if (!editorSelection.itemIds.includes(editorSelection.itemId))
			editorSelection.itemIds = [editorSelection.itemId];
	});

	$effect(() => {
		const itemIds = timelineStore.itemById;
		tiles.pruneWaveformRenderCache(itemIds);
		const existingIds = editorSelection.itemIds.filter((id) => itemIds.has(id));
		if (existingIds.length !== editorSelection.itemIds.length)
			editorSelection.itemIds = existingIds;
		if (editorSelection.itemId && !itemIds.has(editorSelection.itemId)) {
			editorSelection.itemId = existingIds.at(-1) ?? null;
		}
	});

	$effect(() => {
		if (
			editorSelection.transitionId &&
			!transitionsStore.list.some((transition) => transition.id === editorSelection.transitionId)
		) {
			editorSelection.transitionId = null;
		}
	});

	$effect(() => tiles.syncWaveformDemand());

	type TimelineDragKind = ClipDragKind;
	type AdvancedEditTool = Exclude<TimelineTool, 'select'>;
	const activeEditTool = $derived<AdvancedEditTool | null>(
		timelineTool.tool === 'select' ? null : timelineTool.tool
	);
	let hoveredTimelineItemId = $state<string | null>(null);
	/** Smart trim intent or another transient hint for the toolbar chip. */
	let toolbarHint = $state<string | null>(null);
	/**
	 * A move drag draws the selected clips as a ghost offset by pixels and
	 * commits once on release, so pointer moves never touch the store.
	 */
	let moveGhost = $state.raw<{
		offsets: Map<string, { x: number; y: number }>;
		trackIds: Set<string>;
	} | null>(null);
	let pendingMoves: Array<{ id: string; from: number; trackId?: string }> = [];
	/**
	 * A plain edge trim previews only the trimmed clip(s) locally and commits
	 * once on release so pointer moves never rebuild timelineStore or re-render
	 * the Inspector and clip canvases.
	 */
	let trimPreviewOverrides = $state.raw<Map<string, TimelineItem> | null>(null);
	let pendingTrimUpdates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	let syncedScrollLeft = -1;
	let rulerCanvas = $state<HTMLCanvasElement | null>(null);
	let cachedRulerTheme = -1;
	let cachedRulerColors: { border: string; muted: string; font: string } | null = null;
	const trackBadgeById = $derived(trackBadges(timelineStore.tracks));
	const targetedTrackIds = $derived(
		new Set(
			[
				trackTargets.resolve(timelineStore.tracks, 'video'),
				trackTargets.resolve(timelineStore.tracks, 'audio')
			].filter((id): id is string => id !== undefined)
		)
	);
	let drag: null | {
		kind: TimelineDragKind;
		id: string;
		pointerId: number;
		startX: number;
		startY: number;
		original: TimelineItem;
		beforeSnapshot: TimelineSnapshot;
		editItems: TimelineItem[];
		selectedItemIds: string[];
		snapTargets: SnapTarget[];
		rollingNeighbor: TimelineItem | null;
		ripple: boolean;
		rippleMoveIds: string[];
		breakingTransitionIds: string[];
		baseExcludedIds: string[];
		baseBreakingTransitionIds: string[];
		altHeld: boolean;
		stretchHandle: 'start' | 'end';
		slideLeft: TimelineItem | null;
		slideRight: TimelineItem | null;
		trackPushPlan: TrackPushGesturePlan | null;
		trackPushDelta: number;
		/** Track row tops and hit bounds, cached once at drag start to avoid DOM reads per move. */
		rowTops: Map<string, number>;
		rowBounds: Array<{ id: string; top: number; bottom: number }>;
		containerTop: number;
		originalById: Map<string, TimelineItem>;
		activated: boolean;
		collapseSelectionOnClick: boolean;
		latestClientX: number;
		latestClientY: number;
		rafId: number | null;
	} = null;
	let activeSnapTarget = $state<SnapTarget | null>(null);
	let latestLockedItemFrame = $derived.by(() => {
		let latest = Number.NEGATIVE_INFINITY;
		for (const track of mediaTracks(timelineStore.tracks)) {
			if (!isTrackEffectivelyLocked(track.id, timelineStore.tracks)) continue;
			for (const item of timelineStore.itemsByTrackId.get(track.id) ?? []) {
				latest = Math.max(latest, item.from);
			}
		}
		return latest;
	});
	let breakingTransitionPreviewIds = $state.raw<string[]>([]);
	let transitionResize = $state<{
		id: string;
		handle: 'left' | 'right';
		pointerId: number;
		startX: number;
		initialDuration: number;
		currentDuration: number;
		maxDuration: number;
	} | null>(null);
	let marquee = $state<{
		pointerId: number;
		startX: number;
		startY: number;
		currentX: number;
		currentY: number;
		active: boolean;
		additive: boolean;
		baseIds: string[];
		basePrimary: string | null;
		baseTransition: string | null;
		containerLeft: number;
		containerTop: number;
		scrollLeft: number;
		scrollTop: number;
		trackRows: Array<{ id: string; top: number; bottom: number; locked: boolean }>;
		latestClientX: number;
		latestClientY: number;
		rafId: number | null;
		hitIds: string[];
	} | null>(null);
	let marqueePreviewIdSet = $state.raw<Set<string> | null>(null);
	let rejectedMove = $state(false);
	const drops = createTimelineDropTargets({
		scrollContainer: () => scrollContainer,
		headerWidth: TRACK_HEADER_WIDTH,
		pxToFrame: (px) => pxToFrame(px),
		zoom: () => zoom,
		pxPerFrame: () => pxPerFrame,
		snapTargets: () => snapTargetsFor([]),
		setActiveSnapTarget: (target) => (activeSnapTarget = target),
		selectedItemIds: () => editorSelection.itemIds,
		selectItems: (ids) => {
			editorSelection.itemId = ids[0] ?? null;
			editorSelection.itemIds = ids;
		},
		selectTransition: (id) => {
			editorSelection.transitionId = id;
			editorSelection.itemId = null;
			editorSelection.itemIds = [];
		},
		projectId: () => projectId,
		importProjectAsset: () => importProjectAsset,
		onedit: () => onedit()
	});

	// Reactive filmstrip state per video mediaId; frames stream in from the
	// extraction worker and tiles render as they arrive.

	function measureContainerBounds(): void {
		if (!scrollContainer) return;
		const rect = scrollContainer.getBoundingClientRect();
		scrollContainerLeft = rect.left;
		scrollContainerTop = rect.top;
	}

	function updateTimelineViewport(): void {
		timelineViewportAnimationFrame = null;
		if (!scrollContainer) return;
		const { scrollLeft, clientWidth } = scrollContainer;
		if (!hasTimelineViewportChanged(timelineViewport, scrollLeft, clientWidth)) return;
		editorSession.markUserActivity();
		syncedScrollLeft = scrollLeft;
		timelineViewport = { scrollLeft, width: clientWidth };
		timelineStore._setScrollPosition(scrollLeft);
	}

	function scheduleTimelineViewportUpdate(): void {
		if (timelineViewportAnimationFrame !== null) return;
		timelineViewportAnimationFrame = requestAnimationFrame(updateTimelineViewport);
	}

	// Reactive animated-image (GIF/WebP) state per mediaId; frames stream in
	// from the extraction worker and tiles render as they arrive.

	$effect(() => {
		tiles.syncAnimatedImages();
	});

	$effect(() => {
		tiles.syncFilmstrips();
	});

	$effect(() => {
		tiles.syncRasterZoom();
	});

	const fps = $derived(editorSession.fps);
	const zoom = $derived(timelineStore.zoomLevel);
	const pxPerFrame = $derived(timelinePixelsPerFrame(zoom));
	const playheadX = $derived(timelineX(playhead.frame));
	const selectedItemIdSet = $derived(new Set(editorSelection.itemIds));
	const activeSelectedItemIdSet = $derived(marqueePreviewIdSet ?? selectedItemIdSet);
	const sortedMarkers = $derived(
		timelineStore.markers.toSorted((left, right) => left.frame - right.frame)
	);
	const visibleMarkers = $derived.by(() => {
		if (sortedMarkers.length === 0) return sortedMarkers;
		const viewWidth = timelineViewport.width > 0 ? timelineViewport.width : 1200;
		const minFrame = Math.max(0, (timelineViewport.scrollLeft - 200) / pxPerFrame);
		const maxFrame =
			(timelineViewport.scrollLeft + viewWidth - TRACK_HEADER_WIDTH + 200) / pxPerFrame;
		const selectedId = timelineStore.selectedMarkerId;
		return sortedMarkers.filter(
			(marker) => marker.id === selectedId || (marker.frame >= minFrame && marker.frame <= maxFrame)
		);
	});
	const visibleNotes = $derived.by(() => {
		if (!reviewStore.openNotes.length) return [];
		const { scrollLeft, width } = timelineViewport;
		return reviewStore.openNotes.filter(({ place }) => {
			const x = timelineX(place.frame) - scrollLeft;
			return place.present && x >= TRACK_HEADER_WIDTH && x <= (width || 1200);
		});
	});
	const DRAG_THRESHOLD_PIXELS = 5;
	const EMPTY_TIMELINE_ITEM_RANGE_INDEX = buildTimelineItemRangeIndex([]);
	const timelineWidth = $derived(
		TRACK_HEADER_WIDTH + Math.max(800, (timelineStore.maxItemEndFrame + fps * 10) * pxPerFrame)
	);
	const timelineContentFrames = $derived(
		Math.max(fps * 10, timelineStore.maxItemEndFrame + fps * 10)
	);
	let timelineIndexesFrozen = $state(false);
	let frozenTimelineItemRangeIndexes: Map<string, TimelineItemRangeIndex> | null = null;
	let frozenTimelineDensityBucketsByTrackId: Map<
		string,
		ReturnType<typeof buildTimelineDensityBuckets>
	> | null = null;
	let dragPromotedItemIds = $state.raw<string[]>([]);
	const EMPTY_TRACK_ITEMS: readonly TimelineItem[] = [];
	// The store keeps a track's item list identity while its items are
	// unchanged, so these per-track structures rebuild only for edited tracks.
	const rangeIndexByList = new WeakMap<readonly TimelineItem[], TimelineItemRangeIndex>();
	const densityBucketsByIndex = new WeakMap<
		TimelineItemRangeIndex,
		ReturnType<typeof buildTimelineDensityBuckets>
	>();
	const timelineItemRangeIndexes = $derived.by(() => {
		if (timelineIndexesFrozen && frozenTimelineItemRangeIndexes) {
			return frozenTimelineItemRangeIndexes;
		}
		const indexes = new Map<string, TimelineItemRangeIndex>();
		for (const track of mediaTracks(timelineStore.tracks)) {
			const list = timelineStore.itemsByTrackId.get(track.id) ?? EMPTY_TRACK_ITEMS;
			let index = rangeIndexByList.get(list);
			if (!index) {
				index = buildTimelineItemRangeIndex(list);
				rangeIndexByList.set(list, index);
			}
			indexes.set(track.id, index);
		}
		return indexes;
	});
	const timelineDensityBucketsByTrackId = $derived.by(() => {
		if (timelineIndexesFrozen && frozenTimelineDensityBucketsByTrackId) {
			return frozenTimelineDensityBucketsByTrackId;
		}
		const buckets = new Map<string, ReturnType<typeof buildTimelineDensityBuckets>>();
		for (const [trackId, index] of timelineItemRangeIndexes) {
			if (index.items.length >= DENSE_TIMELINE_TRACK_ITEM_THRESHOLD) {
				let trackBuckets = densityBucketsByIndex.get(index);
				if (!trackBuckets) {
					trackBuckets = buildTimelineDensityBuckets(index.items);
					densityBucketsByIndex.set(index, trackBuckets);
				}
				buckets.set(trackId, trackBuckets);
			}
		}
		return buckets;
	});
	const visibleTimelineItemIds = $derived.by(() => {
		const ids = new Set<string>();
		const viewportWidth = timelineViewport.width;
		if (viewportWidth <= 0) return ids;
		const startFrame = Math.max(
			0,
			(timelineViewport.scrollLeft - FILMSTRIP_OVERSCAN_PX) / pxPerFrame
		);
		const endFrame = Math.max(
			0,
			(timelineViewport.scrollLeft + viewportWidth - TRACK_HEADER_WIDTH + FILMSTRIP_OVERSCAN_PX) /
				pxPerFrame
		);
		if (endFrame <= startFrame) return ids;
		const range = { start: startFrame, end: endFrame };
		for (const index of timelineItemRangeIndexes.values()) {
			const visible = queryTimelineItemRange(index, range);
			for (let i = 0; i < visible.length; i++) {
				const item = visible[i]!;
				if (item.mediaId && (item.type === 'video' || item.type === 'image')) {
					ids.add(item.id);
				}
			}
		}
		return ids;
	});
	let frozenNavigatorItems: TimelineItem[] | null = null;
	const navigatorItems = $derived.by(() => {
		if (timelineIndexesFrozen && frozenNavigatorItems) return frozenNavigatorItems;
		const current = timelineStore.items;
		frozenNavigatorItems = current;
		return current;
	});
	function freezeTimelineIndexes(promotedItemIds: string[]): void {
		frozenTimelineItemRangeIndexes = timelineItemRangeIndexes;
		frozenTimelineDensityBucketsByTrackId = timelineDensityBucketsByTrackId;
		frozenNavigatorItems = timelineStore.items;
		dragPromotedItemIds = [...new Set(promotedItemIds)];
		timelineIndexesFrozen = true;
	}
	function releaseTimelineIndexes(): void {
		timelineIndexesFrozen = false;
		frozenTimelineItemRangeIndexes = null;
		frozenTimelineDensityBucketsByTrackId = null;
		frozenNavigatorItems = null;
		dragPromotedItemIds = [];
	}
	function promoteDragItems(itemIds: readonly string[]): void {
		const next = new Set(dragPromotedItemIds);
		for (const id of itemIds) next.add(id);
		if (next.size !== dragPromotedItemIds.length) dragPromotedItemIds = [...next];
	}
	function previewMoveItems(updates: Array<{ id: string; from: number; trackId?: string }>): void {
		promoteDragItems(updates.map(({ id }) => id));
		timelineStore._previewMoveItems(updates);
	}
	function previewUpdateItems(updates: Array<{ id: string; patch: Partial<TimelineItem> }>): void {
		promoteDragItems(updates.map(({ id }) => id));
		timelineStore._previewUpdateItems(updates);
	}
	const timelineTransitionsByTrackId = $derived.by(() => {
		const byTrackId = new Map<string, TimelineTransition[]>();
		for (const transition of transitionsStore.list) {
			const from = timelineStore.itemById.get(transition.fromItemId);
			const to = timelineStore.itemById.get(transition.toItemId);
			if (!from || !to || from.trackId !== to.trackId) continue;
			const list = byTrackId.get(from.trackId);
			if (list) list.push(transition);
			else byTrackId.set(from.trackId, [transition]);
		}
		return byTrackId;
	});

	/**
	 * The selected clip a track keeps mounted while scrolled out of view. Each
	 * track reads it through its own derived, so a click re-plans only the
	 * tracks whose selected clip changed.
	 */
	function trackPromotedItemId(trackId: string): string | null {
		const id = timelineTool.keyboardMoveItemId ?? editorSelection.itemId;
		return id && timelineStore.itemById.get(id)?.trackId === trackId ? id : null;
	}

	function timelineRenderPlan(
		trackId: string,
		promotedItemId: string | null
	): TimelineTrackRenderPlan {
		const index = timelineItemRangeIndexes.get(trackId) ?? EMPTY_TIMELINE_ITEM_RANGE_INDEX;
		const range = timelineCullRange({
			scrollLeft: timelineViewport.scrollLeft,
			viewportWidth: timelineViewport.width,
			headerWidth: TRACK_HEADER_WIDTH,
			pixelsPerFrame: pxPerFrame,
			trackItemCount: index.items.length
		});
		const plan = buildTimelineTrackRenderPlan({
			index,
			range,
			pixelsPerFrame: pxPerFrame,
			selectedItemIds: promotedItemId
				? [promotedItemId, ...dragPromotedItemIds]
				: dragPromotedItemIds,
			primarySelectedItemId: promotedItemId,
			densityBuckets: timelineDensityBucketsByTrackId.get(trackId)
		});
		if (dragPromotedItemIds.length === 0) return plan;
		const nativeById = new Map(
			plan.nativeItems.filter((item) => item.trackId === trackId).map((item) => [item.id, item])
		);
		for (const id of dragPromotedItemIds) {
			const item = timelineStore.itemById.get(id);
			if (item?.trackId === trackId) nativeById.set(id, item);
		}
		return {
			...plan,
			nativeItems: [...nativeById.values()].toSorted(
				(left, right) => left.from - right.from || left.id.localeCompare(right.id)
			)
		};
	}

	function visibleTransitionsForTrack(
		trackId: string,
		plan: TimelineTrackRenderPlan
	): TimelineTransition[] {
		return (timelineTransitionsByTrackId.get(trackId) ?? []).filter((transition) => {
			const from = timelineStore.itemById.get(transition.fromItemId);
			const to = timelineStore.itemById.get(transition.toItemId);
			if (!from || !to || from.trackId !== trackId || to.trackId !== trackId) return false;
			if (transition.id === editorSelection.transitionId) return true;
			const window = resolveTransitionWindow(transition, from, to);
			return !!window && window.endFrame > plan.range.start && window.startFrame < plan.range.end;
		});
	}

	function frameToPx(frame: number): number {
		return frame * pxPerFrame;
	}

	function pxToFrame(px: number): number {
		return Math.max(0, Math.round(px / pxPerFrame));
	}

	function pxDeltaToFrames(px: number): number {
		return Math.round(px / pxPerFrame);
	}

	function timelineX(frame: number): number {
		return TRACK_HEADER_WIDTH + frameToPx(frame);
	}

	// Aim for one label every ~80px. Draw visible ticks onto one sticky canvas
	// so scrolling and zooming never mount or mutate tick DOM nodes.
	const rulerStep = $derived.by(() => {
		const framesPerTickOptions = [1, 5, 10, 30, 60, 150, 300, 600, 1800, 3600];
		const target = Math.ceil(80 / pxPerFrame);
		return framesPerTickOptions.find((option) => option >= target) ?? 3600;
	});

	const rulerCanvasWidth = $derived(
		Math.max(
			1,
			Math.round((timelineViewport.width > 0 ? timelineViewport.width : 1440) - TRACK_HEADER_WIDTH)
		)
	);

	function resolveRulerColors(node: HTMLElement): { border: string; muted: string; font: string } {
		const theme = canvasThemeVersion();
		if (cachedRulerColors && cachedRulerTheme === theme) return cachedRulerColors;
		const style = getComputedStyle(node);
		const forced = forcedTextColor();
		cachedRulerColors = {
			border: forced ?? (style.getPropertyValue('--video-editor-border').trim() || '#3f3f46'),
			muted: forced ?? (style.getPropertyValue('--video-editor-muted').trim() || '#a1a1aa'),
			font: style.fontFamily || 'ui-monospace, SFMono-Regular, Menlo, monospace'
		};
		cachedRulerTheme = theme;
		return cachedRulerColors;
	}

	$effect(() => {
		const canvas = rulerCanvas;
		if (!canvas) return;
		const width = rulerCanvasWidth;
		const height = 24;
		const scrollLeft = timelineViewport.scrollLeft;
		const step = rulerStep;
		const currentPxPerFrame = pxPerFrame;
		// Read timelineWidth untracked so offscreen duration shifts (ripple/undo/redo)
		// do not redraw visible ruler ticks that did not change.
		const maxFrame = (untrack(() => timelineWidth) - TRACK_HEADER_WIDTH) / currentPxPerFrame;
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const targetW = Math.max(1, Math.round(width * dpr));
		const targetH = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== targetW) canvas.width = targetW;
		if (canvas.height !== targetH) canvas.height = targetH;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, width, height);

		const colors = resolveRulerColors(canvas);
		const minFrame = Math.max(0, (scrollLeft - 80) / currentPxPerFrame);
		const endFrame = Math.min(maxFrame, (scrollLeft + width + 80) / currentPxPerFrame);
		const firstTick = Math.floor(minFrame / step) * step;

		ctx.fillStyle = colors.border;
		ctx.beginPath();
		for (let f = firstTick; f <= endFrame + step; f += step) {
			if (f > maxFrame) break;
			const x = Math.round(f * currentPxPerFrame - scrollLeft);
			if (x < -1 || x > width + 1) continue;
			ctx.rect(x, 8, 1, height - 8);
		}
		ctx.fill();

		ctx.fillStyle = colors.muted;
		ctx.font = `12px ${colors.font}`;
		ctx.textBaseline = 'bottom';
		for (let f = firstTick; f <= endFrame + step; f += step) {
			if (f > maxFrame) break;
			const x = Math.round(f * currentPxPerFrame - scrollLeft);
			if (x < -80 || x > width + 8) continue;
			ctx.fillText(tickLabel(f), x + 4, height - 3);
		}
	});

	// Apply programmatic scroll writes after ruler/tile effects so we never trigger
	// an intermediate layout before canvas updates finish.
	$effect(() => {
		const position = timelineStore.scrollPosition;
		if (!scrollContainer || position === syncedScrollLeft) return;
		syncedScrollLeft = position;
		scrollContainer.scrollLeft = position;
		// Undo and sequence switches only set the position, and the browser may clamp it.
		scheduleTimelineViewportUpdate();
	});

	/** m:ss, plus the frame (m:ss:ff) when ticks fall between whole seconds. */
	function tickLabel(frame: number): string {
		const wholeFps = Math.max(1, Math.round(fps));
		const seconds = Math.floor(frame / wholeFps);
		const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
		return rulerStep % wholeFps === 0
			? clock
			: `${clock}:${String(frame % wholeFps).padStart(2, '0')}`;
	}

	interface ClipPalette {
		video: string;
		audio: string;
		image: string;
		text: string;
		subtitle: string;
		shape: string;
		adjustment: string;
		composition: string;
	}

	function clipStyle(item: { from: number; durationInFrames: number; type: string }): string {
		const palette: ClipPalette = {
			video: 'var(--video-editor-clip-video)',
			audio: 'var(--video-editor-clip-audio)',
			image: 'var(--video-editor-clip-image)',
			text: 'var(--video-editor-clip-text)',
			subtitle: 'var(--video-editor-clip-subtitle)',
			shape: 'var(--video-editor-clip-shape)',
			adjustment: 'var(--video-editor-clip-adjustment)',
			composition: 'var(--video-editor-clip-composition)'
		};
		// SAFETY: item.type values are exactly the ClipPalette keys.
		const fill = palette[item.type as keyof ClipPalette] ?? palette.video;
		return `left:${timelineX(item.from)}px;width:${frameToPx(item.durationInFrames)}px;background:${fill}`;
	}

	let frozenLinkedSyncOffsetsById: Map<string, number> | null = null;
	const linkedSyncOffsetsById = $derived.by(() => {
		if (timelineIndexesFrozen && frozenLinkedSyncOffsetsById) return frozenLinkedSyncOffsetsById;
		const next = getLinkedSyncOffsetsById(timelineStore.items, fps);
		frozenLinkedSyncOffsetsById = next;
		return next;
	});

	function linkedSyncOffset(item: TimelineItem): number | null {
		if (item.type !== 'video' && item.type !== 'audio' && item.type !== 'composition') return null;
		if (timelineStore.linkedSelectionEnabled && drag) return null;
		return linkedSyncOffsetsById.get(item.id) ?? null;
	}

	function timelineItemAriaLabel(item: TimelineItem, syncOffsetFrames: number | null): string {
		const parts = [item.label];
		if (item.isReversed) parts.push(m.video_editor_clip_reverse());
		if (syncOffsetFrames !== null) {
			parts.push(
				m.video_editor_linked_sync_offset({
					offset: formatLinkedSyncOffset(syncOffsetFrames, fps)
				})
			);
		}
		parts.push(m.video_editor_clip_keyboard_move());
		return parts.join('. ');
	}

	function transitionGeometry(
		transition: TimelineTransition,
		trackId: string
	): { left: number; width: number } | null {
		const outgoing = timelineStore.itemById.get(transition.fromItemId);
		const incoming = timelineStore.itemById.get(transition.toItemId);
		if (!outgoing || !incoming || outgoing.trackId !== trackId || incoming.trackId !== trackId)
			return null;
		const previewTransition =
			transitionResize?.id === transition.id
				? { ...transition, durationInFrames: transitionResize.currentDuration }
				: transition;
		const window = resolveTransitionWindow(previewTransition, outgoing, incoming);
		if (!window) return null;
		return {
			left: timelineX(window.startFrame),
			width: Math.max(2, frameToPx(window.durationInFrames))
		};
	}

	function selectTransition(id: string): void {
		editorSelection.transitionId = id;
		editorSelection.itemId = null;
		editorSelection.itemIds = [];
	}

	function removeContextTransition(): void {
		if (!contextTransition) return;
		removeTransition(contextTransition.id);
		editorSelection.transitionId = null;
		timelineContextTarget = null;
		onedit();
	}

	function transitionDurationFromPointer(clientX: number): number {
		if (!transitionResize) return 0;
		const delta = pxDeltaToFrames(clientX - transitionResize.startX);
		const raw =
			transitionResize.handle === 'left'
				? transitionResize.initialDuration - delta
				: transitionResize.initialDuration + delta;
		return Math.min(transitionResize.maxDuration, Math.max(2, raw));
	}

	let unwatchTransition: (() => void) | undefined;
	function moveTransitionResize(event: PointerEvent): void {
		if (!transitionResize || event.pointerId !== transitionResize.pointerId) return;
		transitionResize.currentDuration = transitionDurationFromPointer(event.clientX);
	}

	function finishTransitionResize(cancelled = false): void {
		if (!transitionResize) return;
		const resize = transitionResize;
		transitionResize = null;
		unwatchTransition?.();
		window.removeEventListener('pointermove', moveTransitionResize);
		window.removeEventListener('pointerup', releaseTransitionResize);
		window.removeEventListener('pointercancel', cancelTransitionResize);
		if (
			!cancelled &&
			resize.currentDuration !== resize.initialDuration &&
			updateTransition(resize.id, { durationInFrames: resize.currentDuration })
		) {
			onedit();
		}
	}

	function releaseTransitionResize(event: PointerEvent): void {
		if (!transitionResize || event.pointerId !== transitionResize.pointerId) return;
		finishTransitionResize();
	}

	function cancelTransitionResize(event?: PointerEvent): void {
		if (event && event.pointerId !== transitionResize?.pointerId) return;
		finishTransitionResize(true);
	}

	function startTransitionResize(
		event: PointerEvent,
		transition: TimelineTransition,
		handle: 'left' | 'right'
	): void {
		if (event.button !== 0) return;
		clearHoverPreview();
		const outgoing = timelineStore.itemById.get(transition.fromItemId);
		const incoming = timelineStore.itemById.get(transition.toItemId);
		if (!outgoing || !incoming) return;
		event.preventDefault();
		event.stopPropagation();
		selectTransition(transition.id);
		const maxDuration = getMaxTransitionDuration(outgoing, incoming);
		transitionResize = {
			id: transition.id,
			handle,
			pointerId: event.pointerId,
			startX: event.clientX,
			initialDuration: transition.durationInFrames,
			currentDuration: transition.durationInFrames,
			maxDuration
		};
		unwatchTransition?.();
		unwatchTransition = watchDragInterruption(cancelTransitionResize);
		window.addEventListener('pointermove', moveTransitionResize);
		window.addEventListener('pointerup', releaseTransitionResize);
		window.addEventListener('pointercancel', cancelTransitionResize);
	}

	function resizeTransitionWithKeyboard(
		event: KeyboardEvent,
		transition: TimelineTransition,
		handle: 'left' | 'right'
	): void {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		const current =
			transitionsStore.list.find((candidate) => candidate.id === transition.id) ?? transition;
		const outgoing = timelineStore.itemById.get(current.fromItemId);
		const incoming = timelineStore.itemById.get(current.toItemId);
		if (!outgoing || !incoming) return;
		event.preventDefault();
		event.stopPropagation();
		selectTransition(current.id);
		const direction = event.key === 'ArrowRight' ? 1 : -1;
		const handleDirection = handle === 'right' ? direction : -direction;
		const step = event.shiftKey ? 10 : 1;
		const maxDuration = getMaxTransitionDuration(outgoing, incoming);
		const durationInFrames = Math.min(
			maxDuration,
			Math.max(2, current.durationInFrames + handleDirection * step)
		);
		if (
			durationInFrames !== current.durationInFrames &&
			updateTransition(current.id, { durationInFrames })
		) {
			onedit();
		}
	}

	function frameFromClientX(clientX: number): number | undefined {
		if (!scrollContainer) return;
		const rect = scrollContainer.getBoundingClientRect();
		return pxToFrame(clientX - rect.left + scrollContainer.scrollLeft - TRACK_HEADER_WIDTH);
	}

	function prepareTimelineContextMenu(event: MouseEvent): void {
		const element = event.target instanceof Element ? event.target : null;
		const transitionId =
			element?.closest<HTMLElement>('[data-transition-id]')?.dataset.transitionId;
		if (transitionId && transitionsStore.list.some((candidate) => candidate.id === transitionId)) {
			selectTransition(transitionId);
			timelineStore._setSelectedMarkerId(null);
			timelineContextTarget = { kind: 'transition', transitionId };
			return;
		}

		const itemId = element?.closest<HTMLElement>('[data-timeline-item-id]')?.dataset.timelineItemId;
		if (itemId && timelineStore.itemById.has(itemId)) {
			if (!editorSelection.itemIds.includes(itemId)) {
				const selection = updateTimelineItemSelection(
					timelineStore.items,
					editorSelection.itemIds,
					itemId,
					timelineStore.linkedSelectionEnabled,
					false
				);
				editorSelection.itemIds = selection.ids;
			}
			editorSelection.itemId = itemId;
			editorSelection.transitionId = null;
			timelineStore._setSelectedMarkerId(null);
			timelineContextTarget = {
				kind: 'items',
				itemIds: editorSelection.itemIds.filter((id) => timelineStore.itemById.has(id)),
				primaryId: itemId
			};
			return;
		}

		const markerId =
			element?.closest<HTMLElement>('[data-timeline-marker]')?.dataset.timelineMarker;
		if (markerId) {
			const marker = timelineStore.markers.find((candidate) => candidate.id === markerId);
			if (!marker) return;
			markers.selectMarker(marker);
			timelineContextTarget = { kind: 'marker', markerId };
			return;
		}

		const trackId = element?.closest<HTMLElement>('[data-track]')?.dataset.track ?? null;
		const frame = frameFromClientX(event.clientX) ?? timelineStore.currentFrame;
		timelineContextTarget = { kind: 'space', frame, trackId };
	}

	function openTimelineContextMenuFromKeyboard(event: KeyboardEvent): void {
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
		event.preventDefault();
		event.stopPropagation();
		const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
		if (!(target instanceof HTMLElement)) return;
		const bounds = target.getBoundingClientRect();
		target.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: bounds.left + bounds.width / 2,
				clientY: bounds.top + bounds.height / 2
			})
		);
	}

	function addContextMarker(frame: number): void {
		const markerId = addMarker(frame);
		timelineStore._setSelectedMarkerId(markerId);
		setCurrentFrame(frame);
		editorSelection.itemId = null;
		editorSelection.itemIds = [];
		editorSelection.transitionId = null;
		onedit();
	}

	function addContextMarkerFromMenu(): void {
		const target = timelineContextTarget;
		if (target?.kind !== 'space') return;
		addContextMarker(target.frame);
	}

	function pasteAtContextSpace(): void {
		const target = timelineContextTarget;
		if (target?.kind !== 'space') return;
		void editorCommands.invoke('clipboard.paste', {
			frame: target.frame,
			trackId: target.trackId
		});
	}

	function seekAndSkim(clientX: number): void {
		if (timelineStore.seekLocked) return;
		const frame = frameFromClientX(clientX);
		if (frame === undefined) return;
		setCurrentFrame(frame);
		audioSkimController.schedule(frame);
	}

	function scheduleAudioSkimStop(): void {
		if (audioSkimStopTimer) clearTimeout(audioSkimStopTimer);
		audioSkimStopTimer = setTimeout(() => {
			audioSkimStopTimer = null;
			audioSkimController.stop();
		}, 90);
	}

	let unwatchRuler: (() => void) | undefined;
	function moveRulerScrub(event: PointerEvent): void {
		if (!rulerScrub || rulerScrub.pointerId !== event.pointerId) return;
		if (rulerScrub.note) {
			if (Math.abs(event.clientX - rulerScrub.note.startX) < DRAG_THRESHOLD_PIXELS) return;
			rulerScrub.note = undefined;
		}
		rulerScrub.latestClientX = event.clientX;
		if (rulerScrub.animationFrame !== null) return;
		rulerScrub.animationFrame = requestAnimationFrame(() => {
			if (!rulerScrub) return;
			rulerScrub.animationFrame = null;
			seekAndSkim(rulerScrub.latestClientX);
		});
	}

	function finishRulerScrub(event: PointerEvent): void {
		if (!rulerScrub || rulerScrub.pointerId !== event.pointerId) return;
		if (rulerScrub.animationFrame !== null) cancelAnimationFrame(rulerScrub.animationFrame);
		const { note } = rulerScrub;
		if (!note) seekAndSkim(event.clientX);
		rulerScrub = null;
		unwatchRuler?.();
		window.removeEventListener('pointermove', moveRulerScrub);
		window.removeEventListener('pointerup', finishRulerScrub);
		window.removeEventListener('pointercancel', cancelRulerScrub);
		scheduleAudioSkimStop();
		if (note) {
			shuttleScrubResume.cancel();
			selectNote(note.entry);
			openNotes?.();
		} else shuttleScrubResume.commit();
	}

	function cancelRulerScrub(event?: PointerEvent): void {
		if (event && rulerScrub && rulerScrub.pointerId !== event.pointerId) return;
		const animationFrame = rulerScrub?.animationFrame;
		if (animationFrame !== null && animationFrame !== undefined) {
			cancelAnimationFrame(animationFrame);
		}
		rulerScrub = null;
		unwatchRuler?.();
		window.removeEventListener('pointermove', moveRulerScrub);
		window.removeEventListener('pointerup', finishRulerScrub);
		window.removeEventListener('pointercancel', cancelRulerScrub);
		audioSkimController.stop();
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
	}

	function startRulerScrub(event: PointerEvent, entry?: PlacedNote): void {
		if (event.button !== 0 || rulerScrub || timelineStore.seekLocked) return;
		clearHoverPreview();
		event.preventDefault();
		event.stopPropagation();
		shuttleScrubResume.begin();
		if (audioSkimStopTimer) clearTimeout(audioSkimStopTimer);
		audioSkimStopTimer = null;
		rulerScrub = {
			note: entry && { entry, startX: event.clientX },
			pointerId: event.pointerId,
			latestClientX: event.clientX,
			animationFrame: null
		};
		if (!entry) seekAndSkim(event.clientX);
		unwatchRuler?.();
		unwatchRuler = watchDragInterruption(cancelRulerScrub);
		window.addEventListener('pointermove', moveRulerScrub);
		window.addEventListener('pointerup', finishRulerScrub);
		window.addEventListener('pointercancel', cancelRulerScrub);
	}

	function onRulerKeydown(event: KeyboardEvent): void {
		if (timelineStore.seekLocked) return;
		const frame = nextKeyboardFrame(
			timelineStore.currentFrame,
			event.key,
			event.shiftKey,
			fps,
			timelineStore.maxItemEndFrame
		);
		if (frame === null) return;
		event.preventDefault();
		setCurrentFrame(frame);
		audioSkimController.schedule(frame);
		scheduleAudioSkimStop();
	}

	function applyTrackHeightResize(clientY: number): void {
		if (!trackHeightResize) return;
		const height = clampTrackHeight(
			trackHeightResize.startHeight + clientY - trackHeightResize.startY
		);
		const nextTracks = trackHeightResize.applyToAll
			? resizeAllTracksInList(timelineStore.tracks, height)
			: resizeTrackInList(timelineStore.tracks, trackHeightResize.trackId, height);
		if (nextTracks === timelineStore.tracks) return;
		// Keep drag previews out of the dirty state until pointer-up commits once.
		timelineStore.setAll({ tracks: nextTracks });
		trackHeightResize.changed = true;
	}

	let unwatchTrackHeight: (() => void) | undefined;
	function moveTrackHeightResize(event: PointerEvent): void {
		if (!trackHeightResize || event.pointerId !== trackHeightResize.pointerId) return;
		event.preventDefault();
		applyTrackHeightResize(event.clientY);
	}

	function cleanupTrackHeightResize(): void {
		if (!trackHeightResize) return;
		document.body.style.cursor = trackHeightResize.bodyCursor;
		document.body.style.userSelect = trackHeightResize.bodyUserSelect;
		unwatchTrackHeight?.();
		window.removeEventListener('pointermove', moveTrackHeightResize);
		window.removeEventListener('pointerup', finishTrackHeightResize);
		window.removeEventListener('pointercancel', cancelTrackHeightResize);
		trackHeightResize = null;
	}

	function completeTrackHeightResize(cancelled: boolean): void {
		if (!trackHeightResize) return;
		const beforeSnapshot = trackHeightResize.beforeSnapshot;
		const changed = trackHeightResize.changed;
		if (cancelled && changed) restoreSnapshot(beforeSnapshot);
		if (!cancelled && changed) timelineStore._setTracks([...timelineStore.tracks]);
		cleanupTrackHeightResize();
		if (!cancelled && changed) {
			commandHistory.addUndoEntry({ type: 'RESIZE_TRACK_HEIGHT' }, beforeSnapshot);
			onedit();
		}
	}

	function finishTrackHeightResize(event: PointerEvent): void {
		if (!trackHeightResize || event.pointerId !== trackHeightResize.pointerId) return;
		event.preventDefault();
		applyTrackHeightResize(event.clientY);
		completeTrackHeightResize(false);
	}

	function cancelTrackHeightResize(event?: PointerEvent): void {
		if (event && trackHeightResize && event.pointerId !== trackHeightResize.pointerId) return;
		completeTrackHeightResize(true);
	}

	function startTrackHeightResize(event: PointerEvent, trackId: string): void {
		if (event.button !== 0 || trackHeightResize) return;
		clearHoverPreview();
		const track = timelineStore.tracks.find((candidate) => candidate.id === trackId);
		if (!track) return;
		event.preventDefault();
		event.stopPropagation();
		editorSession.pausePlayback();
		trackHeightResize = {
			pointerId: event.pointerId,
			trackId,
			startY: event.clientY,
			startHeight: track.height,
			applyToAll: event.altKey,
			beforeSnapshot: captureSnapshot(),
			changed: false,
			bodyCursor: document.body.style.cursor,
			bodyUserSelect: document.body.style.userSelect
		};
		document.body.style.cursor = 'row-resize';
		document.body.style.userSelect = 'none';
		unwatchTrackHeight?.();
		unwatchTrackHeight = watchDragInterruption(cancelTrackHeightResize);
		window.addEventListener('pointermove', moveTrackHeightResize);
		window.addEventListener('pointerup', finishTrackHeightResize);
		window.addEventListener('pointercancel', cancelTrackHeightResize);
	}

	function resetTrackHeight(event: MouseEvent, trackId: string): void {
		event.preventDefault();
		event.stopPropagation();
		const before = captureSnapshot();
		const next = resetTrackHeightsInList(timelineStore.tracks, trackId, event.altKey);
		if (next === timelineStore.tracks) return;
		timelineStore._setTracks(next);
		commandHistory.addUndoEntry({ type: 'RESET_TRACK_HEIGHT' }, before);
		onedit();
	}

	function resizeTrackHeightFromKeyboard(event: KeyboardEvent, trackId: string): void {
		const track = timelineStore.tracks.find((candidate) => candidate.id === trackId);
		if (!track) return;
		const height = nextTrackHeightKeyboard(track.height, event.key, event.shiftKey);
		if (height === null) return;
		event.preventDefault();
		event.stopPropagation();
		const before = captureSnapshot();
		const next = event.altKey
			? resizeAllTracksInList(timelineStore.tracks, height)
			: resizeTrackInList(timelineStore.tracks, trackId, height);
		if (next === timelineStore.tracks) return;
		timelineStore._setTracks(next);
		commandHistory.addUndoEntry({ type: 'RESIZE_TRACK_HEIGHT' }, before);
		onedit();
	}

	function marqueeStyle(): string {
		if (!marquee) return '';
		const left =
			Math.min(marquee.startX, marquee.currentX) - marquee.containerLeft + marquee.scrollLeft;
		const top =
			Math.min(marquee.startY, marquee.currentY) - marquee.containerTop + marquee.scrollTop;
		return `left:0;top:0;transform:translate3d(${left}px,${top}px,0);width:${Math.abs(marquee.currentX - marquee.startX)}px;height:${Math.abs(marquee.currentY - marquee.startY)}px;will-change:transform`;
	}

	function updateMarqueeSelection(): void {
		if (!marquee?.active || !scrollContainer) return;
		const scrollLeft = timelineViewport.scrollLeft;
		const scrollTop = scrollContainer.scrollTop;
		marquee.scrollLeft = scrollLeft;
		marquee.scrollTop = scrollTop;
		const selectionRect = {
			left: Math.min(marquee.startX, marquee.currentX),
			right: Math.max(marquee.startX, marquee.currentX),
			top: Math.min(marquee.startY, marquee.currentY) - marquee.containerTop + scrollTop,
			bottom: Math.max(marquee.startY, marquee.currentY) - marquee.containerTop + scrollTop
		};
		const contentLeft =
			selectionRect.left - marquee.containerLeft + scrollLeft - TRACK_HEADER_WIDTH;
		const contentRight =
			selectionRect.right - marquee.containerLeft + scrollLeft - TRACK_HEADER_WIDTH;
		const frameRange = {
			start: Math.max(0, contentLeft / pxPerFrame),
			end: Math.max(0, contentRight / pxPerFrame)
		};
		const hitIds: string[] = [];
		if (frameRange.end > frameRange.start) {
			for (let i = 0; i < marquee.trackRows.length; i++) {
				const row = marquee.trackRows[i]!;
				if (row.locked || row.top >= selectionRect.bottom || row.bottom <= selectionRect.top)
					continue;
				const index = timelineItemRangeIndexes.get(row.id);
				if (!index) continue;
				const hits = queryTimelineItemRange(index, frameRange);
				for (let j = 0; j < hits.length; j++) hitIds.push(hits[j]!.id);
			}
		}
		marquee.hitIds = hitIds;
		const nextSet = new Set<string>(marquee.additive ? marquee.baseIds : undefined);
		for (let i = 0; i < hitIds.length; i++) nextSet.add(hitIds[i]!);
		if (
			marqueePreviewIdSet &&
			marqueePreviewIdSet.size === nextSet.size &&
			hitIds.every((id) => marqueePreviewIdSet!.has(id))
		) {
			return;
		}
		marqueePreviewIdSet = nextSet;
	}

	let unwatchMarquee: (() => void) | undefined;
	function onMarqueePointerMove(event: PointerEvent): void {
		if (marquee?.pointerId !== event.pointerId) return;
		marquee.latestClientX = event.clientX;
		marquee.latestClientY = event.clientY;
		if (marquee.rafId !== null) return;
		marquee.rafId = requestAnimationFrame(() => {
			if (!marquee) return;
			marquee.rafId = null;
			marquee.currentX = marquee.latestClientX;
			marquee.currentY = marquee.latestClientY;
			if (
				!marquee.active &&
				Math.hypot(marquee.currentX - marquee.startX, marquee.currentY - marquee.startY) >=
					DRAG_THRESHOLD_PIXELS
			) {
				marquee.active = true;
			}
			updateMarqueeSelection();
		});
	}

	function finishMarquee(event: PointerEvent): void {
		if (marquee?.pointerId !== event.pointerId) return;
		const completed = marquee;
		if (completed.rafId !== null) cancelAnimationFrame(completed.rafId);
		if (completed.active) {
			completed.currentX = completed.latestClientX;
			completed.currentY = completed.latestClientY;
			updateMarqueeSelection();
			editorSelection.transitionId = null;
			const nextIds = completed.additive
				? Array.from(new Set([...completed.baseIds, ...completed.hitIds]))
				: completed.hitIds;
			editorSelection.itemIds = nextIds;
			editorSelection.itemId = completed.hitIds.at(-1) ?? nextIds.at(-1) ?? null;
		} else if (!completed.additive) {
			editorSelection.itemIds = [];
			editorSelection.itemId = null;
			editorSelection.transitionId = null;
		}
		marqueePreviewIdSet = null;
		marquee = null;
		unwatchMarquee?.();
		window.removeEventListener('pointermove', onMarqueePointerMove);
		window.removeEventListener('pointerup', finishMarquee);
		window.removeEventListener('pointercancel', cancelMarquee);
	}

	function cancelMarquee(event?: PointerEvent): void {
		if (!marquee || (event && marquee.pointerId !== event.pointerId)) return;
		const previous = marquee;
		if (previous.rafId !== null) cancelAnimationFrame(previous.rafId);
		marqueePreviewIdSet = null;
		marquee = null;
		unwatchMarquee?.();
		window.removeEventListener('pointermove', onMarqueePointerMove);
		window.removeEventListener('pointerup', finishMarquee);
		window.removeEventListener('pointercancel', cancelMarquee);
		editorSelection.itemIds = previous.baseIds;
		editorSelection.itemId = previous.basePrimary;
		editorSelection.transitionId = previous.baseTransition;
	}
	function startMarquee(event: PointerEvent): void {
		if (event.button !== 0 || drag || marquee) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		if (target.closest('button, input, select, textarea, [role=slider], [data-marquee-ignore]'))
			return;
		if (!scrollContainer) return;
		const containerRect = scrollContainer.getBoundingClientRect();
		scrollContainerLeft = containerRect.left;
		scrollContainerTop = containerRect.top;
		if (event.clientX < containerRect.left + TRACK_HEADER_WIDTH) return;
		clearHoverPreview();
		event.preventDefault();
		const additive = event.metaKey || event.ctrlKey || event.shiftKey;
		const lockedSet = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const trackRows: Array<{ id: string; top: number; bottom: number; locked: boolean }> = [];
		for (const trackElement of scrollContainer.querySelectorAll<HTMLElement>('[data-track]')) {
			const id = trackElement.dataset.track;
			if (!id) continue;
			const top = trackElement.offsetTop;
			trackRows.push({
				id,
				top,
				bottom: top + trackElement.offsetHeight,
				locked: lockedSet.has(id)
			});
		}
		marquee = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			currentX: event.clientX,
			currentY: event.clientY,
			active: false,
			additive,
			baseIds: [...editorSelection.itemIds],
			basePrimary: editorSelection.itemId,
			baseTransition: editorSelection.transitionId,
			containerLeft: containerRect.left,
			containerTop: containerRect.top,
			scrollLeft: scrollContainer.scrollLeft,
			scrollTop: scrollContainer.scrollTop,
			trackRows,
			latestClientX: event.clientX,
			latestClientY: event.clientY,
			rafId: null,
			hitIds: []
		};
		unwatchMarquee?.();
		unwatchMarquee = watchDragInterruption(cancelMarquee);
		window.addEventListener('pointermove', onMarqueePointerMove);
		window.addEventListener('pointerup', finishMarquee);
		window.addEventListener('pointercancel', cancelMarquee);
	}

	// Only the track push tool shows availability; skip the per-item gaps otherwise.
	const trackPushGaps = $derived(
		activeEditTool === 'track-push' ? trackPushGapsByItemId(timelineStore.items) : null
	);

	function trackPushAvailability(item: TimelineItem): 'ready' | 'no-gap' | 'locked' {
		const gap = trackPushGaps?.get(item.id) ?? trackPushGapBefore(item, timelineStore.items);
		if (gap <= 0) return 'no-gap';
		if (latestLockedItemFrame >= item.from) return 'locked';
		return 'ready';
	}

	function trackPushTitle(item: TimelineItem): string {
		const availability = trackPushAvailability(item);
		if (availability === 'no-gap') return m.video_editor_track_push_no_gap();
		if (availability === 'locked') return m.video_editor_track_push_locked();
		return `${m.video_editor_track_push_handle()}. ${m.video_editor_track_push_hint()}`;
	}

	function snapTargetsFor(ids: string[]): SnapTarget[] {
		const targets = buildSnapTargets({
			items: timelineStore.items,
			itemById: timelineStore.itemById,
			tracks: timelineStore.tracks,
			transitions: transitionsStore.list,
			markers: timelineStore.markers,
			currentFrame: timelineStore.currentFrame,
			durationInFrames: timelineStore.maxItemEndFrame + fps * 10,
			fps,
			zoomLevel: zoom,
			excludeItemIds: ids
		});
		if (!editorSession.snapCutsToKeyframes) return targets;
		// Edges of the dragged clips snap to their own source keyframes.
		const extra: SnapTarget[] = [];
		for (const id of ids) {
			const item = timelineStore.itemById.get(id);
			if (!item?.mediaId) continue;
			for (const frame of keyframeFramesForItem(item, mediaPool.get(item.mediaId), fps)) {
				extra.push({ frame, type: 'keyframe', itemId: id });
			}
		}
		if (extra.length === 0) return targets;
		return sortSnapTargets([...targets, ...extra]);
	}

	function findRollingNeighbor(item: TimelineItem, kind: TimelineDragKind): TimelineItem | null {
		if (kind === 'trim-end') {
			const end = item.from + item.durationInFrames;
			return (
				queryTimelineItemRange(
					timelineItemRangeIndexes.get(item.trackId) ?? EMPTY_TIMELINE_ITEM_RANGE_INDEX,
					{ start: end, end: end + 1 }
				).find((candidate) => candidate.id !== item.id && candidate.from === end) ?? null
			);
		}
		if (kind === 'trim-start') {
			return (
				queryTimelineItemRange(
					timelineItemRangeIndexes.get(item.trackId) ?? EMPTY_TIMELINE_ITEM_RANGE_INDEX,
					{ start: item.from - 1, end: item.from }
				).find(
					(candidate) =>
						candidate.id !== item.id && candidate.from + candidate.durationInFrames === item.from
				) ?? null
			);
		}
		return null;
	}

	interface SlideNeighbors {
		left: TimelineItem | null;
		right: TimelineItem | null;
	}

	function findSlideNeighbors(item: TimelineItem): SlideNeighbors {
		const end = item.from + item.durationInFrames;
		const index = timelineItemRangeIndexes.get(item.trackId) ?? EMPTY_TIMELINE_ITEM_RANGE_INDEX;
		const leftCandidates = queryTimelineItemRange(index, {
			start: item.from - 1,
			end: item.from
		});
		const rightCandidates = queryTimelineItemRange(index, { start: end, end: end + 1 });
		return {
			left:
				leftCandidates.find(
					(candidate) =>
						candidate.id !== item.id && candidate.from + candidate.durationInFrames === item.from
				) ?? null,
			right:
				rightCandidates.find((candidate) => candidate.id !== item.id && candidate.from === end) ??
				null
		};
	}

	function unlockedEditItems(snapshot: TimelineSnapshot): TimelineItem[] {
		const lockedTrackIds = new Set(
			effectiveMediaTracks(snapshot.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		return snapshot.items.map((item) =>
			(!timelineStore.linkedSelectionEnabled || lockedTrackIds.has(item.trackId)) &&
			item.linkedGroupId
				? { ...item, linkedGroupId: undefined }
				: item
		);
	}

	function selectItem(event: MouseEvent, id: string): void {
		applyItemSelection(id, event.metaKey || event.ctrlKey || event.shiftKey ? 'toggle' : 'replace');
	}

	function applyItemSelection(id: string, mode: 'toggle' | 'replace'): void {
		const previousPrimaryId = editorSelection.itemId;
		editorSelection.transitionId = null;
		const selection = updateTimelineItemSelection(
			timelineStore.items,
			editorSelection.itemIds,
			id,
			timelineStore.linkedSelectionEnabled,
			mode === 'toggle'
		);
		editorSelection.itemIds = selection.ids;
		editorSelection.itemId = selection.primaryId;
		if (editorSelection.itemId !== previousPrimaryId) {
			emitEditorSound('select', editorSession.clock.isPlaying);
		}
	}

	function splitTimelineItemAtFrame(itemId: string, frame: number): boolean {
		const targetIds = timelineStore.linkedSelectionEnabled
			? expandSelectionWithLinkedItems(timelineStore.items, [itemId])
			: [itemId];
		const result = splitItemsAtFrame(frame, targetIds);
		if (result.left.length === 0) return false;
		editorSelection.itemIds = result.left;
		editorSelection.itemId = result.left.includes(itemId) ? itemId : (result.left.at(-1) ?? null);
		editorSelection.transitionId = null;
		onedit();
		return true;
	}

	function razorSplitTimelineItem(event: PointerEvent, itemId: string): void {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const frame = frameFromClientX(event.clientX);
		if (frame !== undefined) splitTimelineItemAtFrame(itemId, frame);
	}

	function splitHoveredTimelineItem(): void {
		if (!hoveredTimelineItemId) return;
		const frame = $timelinePreviewScrub.frame ?? timelineStore.currentFrame;
		splitTimelineItemAtFrame(hoveredTimelineItemId, frame);
	}

	/**
	 * Enter or Space on a focused clip: the Blade splits it at the playhead;
	 * otherwise the clip enters keyboard move mode, where Left and Right move it
	 * until Enter commits or Esc cancels. Plain arrows step the playhead.
	 */
	function handleClipActivate(item: TimelineItem): void {
		if (activeEditTool === 'razor') {
			splitTimelineItemAtFrame(item.id, timelineStore.currentFrame);
			return;
		}
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) return;
		if (!editorSelection.itemIds.includes(item.id)) applyItemSelection(item.id, 'replace');
		keyboardMoveBefore = captureSnapshot();
		timelineTool.keyboardMoveItemId = item.id;
	}

	let keyboardMoveBefore: TimelineSnapshot | null = null;

	function finishKeyboardMove(cancelled: boolean): void {
		const before = keyboardMoveBefore;
		keyboardMoveBefore = null;
		timelineTool.keyboardMoveItemId = null;
		if (!before || snapshotsEqual(before, captureSnapshot())) return;
		if (cancelled) {
			restoreSnapshot(before);
			return;
		}
		commandHistory.addUndoEntry({ type: 'MOVE_ITEMS' }, before);
		onedit();
	}

	function nudgeKeyboardMove(delta: number): void {
		const item = timelineTool.keyboardMoveItemId
			? timelineStore.itemById.get(timelineTool.keyboardMoveItemId)
			: undefined;
		if (!item) {
			finishKeyboardMove(true);
			return;
		}
		const editItems = unlockedEditItems(captureSnapshot());
		timelineStore._moveItems(
			planLinkedMoveGesture(
				item,
				Math.max(0, item.from + delta),
				editItems,
				editorSelection.itemIds.includes(item.id) ? editorSelection.itemIds : [item.id]
			)
		);
	}

	const keyboardMoveItem = $derived(
		timelineTool.keyboardMoveItemId
			? timelineStore.itemById.get(timelineTool.keyboardMoveItemId)
			: undefined
	);
	const keyboardMoveHint = $derived(
		keyboardMoveItem ? m.video_editor_keyboard_move_hint({ name: keyboardMoveItem.label }) : null
	);

	// Keyboard move mode owns the arrows, Enter and Esc while a clip is in it.
	const keyboardMoveCommand = defineEditorCommand({
		id: 'timeline.keyboardMove',
		label: m.video_editor_timeline,
		scope: 'timeline',
		keys: ['left', 'right', 'shift+left', 'shift+right', 'enter', 'escape'],
		phase: 'capture',
		target: 'text',
		repeat: true,
		run: (ctx) => {
			const key = ctx.event?.key;
			if (key === 'Enter') finishKeyboardMove(false);
			else if (key === 'Escape') finishKeyboardMove(true);
			else nudgeKeyboardMove((key === 'ArrowLeft' ? -1 : 1) * (ctx.event?.shiftKey ? 10 : 1));
			return { ok: true };
		}
	});

	/** Neighbours and transition bridges at a clip's edges, for smart trim zones. */
	function clipTrimContext(item: TimelineItem): ClipTrimContext {
		return {
			hasLeftNeighbor: findRollingNeighbor(item, 'trim-start') !== null,
			hasRightNeighbor: findRollingNeighbor(item, 'trim-end') !== null,
			hasStartBridge: transitionsStore.list.some((transition) => transition.toItemId === item.id),
			hasEndBridge: transitionsStore.list.some((transition) => transition.fromItemId === item.id)
		};
	}

	function groupWithSelection(trackId: string): void {
		const ids = selectedTrackIds.includes(trackId)
			? selectedTrackIds
			: [...selectedTrackIds, trackId];
		void editorCommands.invoke('track.group', { trackIds: ids }).then((result) => {
			if (result.ok) selectedTrackIds = [];
		});
	}

	function consolidateSelection(): void {
		if (!captionConsolidationTarget) return;
		const result = consolidateCaptionItems(captionConsolidationTarget);
		if (result.itemIds.length === 0) return;
		editorSelection.itemIds = result.itemIds;
		editorSelection.itemId = result.itemIds.at(-1) ?? null;
		onedit();
	}

	function panelCommand(
		id: string,
		shortcuts: EditorShortcutId[],
		run: (shortcut: EditorShortcutId | undefined) => void
	) {
		return defineEditorCommand({
			id: `timeline.${id}`,
			label: shortcutCommandLabels[shortcuts[0]!],
			scope: 'timeline',
			shortcuts,
			repeat: true,
			run: (ctx) => {
				run(ctx.shortcut);
				return { ok: true };
			}
		});
	}

	// Keyboard placement of a dragged-in media request owns its keys until it commits.
	const placementCommand = defineEditorCommand({
		id: 'timeline.placeMedia',
		label: m.video_editor_timeline,
		scope: 'timeline',
		keys: ['escape', 'enter', 'up', 'down', 'left', 'right', 'shift+left', 'shift+right'],
		target: 'any',
		repeat: true,
		run: (ctx) => {
			if (ctx.event) drops.handleAccessibleMediaPlacementKey(ctx.event);
			return { ok: true };
		}
	});

	const panelCommands = [
		panelCommand('selectAll', ['COMPOSITION_SELECT_ALL'], () => {
			editorSelection.itemIds = timelineStore.items
				.filter(
					(item) =>
						!item.sequenceColorGrade &&
						!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
				)
				.map((item) => item.id);
			editorSelection.itemId = editorSelection.itemIds.at(-1) ?? null;
			editorSelection.transitionId = null;
		}),
		panelCommand('zoomIn', ['ZOOM_IN'], () => zoomBy(TIMELINE_ZOOM_STEP)),
		panelCommand('zoomOut', ['ZOOM_OUT'], () => zoomBy(1 / TIMELINE_ZOOM_STEP)),
		panelCommand('zoomTo100', ['ZOOM_TO_100', 'ZOOM_TO_100_ALT'], () => zoomTo100()),
		panelCommand('zoomToFit', ['ZOOM_TO_FIT'], () => zoomToFit()),
		panelCommand('clearKeyframes', ['CLEAR_KEYFRAMES'], () => openClearKeyframesDialog()),
		panelCommand('splitAtCursor', ['SPLIT_AT_CURSOR'], () => splitHoveredTimelineItem()),
		panelCommand('editPoint', ['PREVIOUS_SNAP_POINT', 'NEXT_SNAP_POINT'], (shortcut) => {
			const points = timelineNavigationSnapPoints({
				items: timelineStore.items,
				tracks: timelineStore.tracks,
				transitions: transitionsStore.list,
				markers: timelineStore.markers
			});
			const frame =
				shortcut === 'NEXT_SNAP_POINT'
					? points.find((point) => point > timelineStore.currentFrame)
					: points.findLast((point) => point < timelineStore.currentFrame);
			if (frame !== undefined) setCurrentFrame(frame);
		})
	];

	function isRateStretchKind(kind: TimelineDragKind): boolean {
		return kind === 'rate-stretch' || kind === 'rate-stretch-start' || kind === 'rate-stretch-end';
	}

	function rateStretchHandle(kind: TimelineDragKind): 'start' | 'end' {
		return kind === 'rate-stretch-start' ? 'start' : 'end';
	}

	/**
	 * Starts a clip gesture. `mode` comes from the smart trim zone under the
	 * pointer; Shift (ripple) and Alt (roll) still override it while held.
	 */
	function startDrag(
		event: PointerEvent,
		id: string,
		requestedKind: TimelineDragKind,
		mode: 'ripple' | 'roll' | null = null
	): void {
		if (event.button !== 0) return;
		shuttleScrubResume.cancel();
		clearHoverPreview();
		breakingTransitionPreviewIds = [];
		event.stopPropagation();
		const focusTarget = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		const modifiesSelection =
			requestedKind === 'move' && (event.metaKey || event.ctrlKey || event.shiftKey);
		const collapseSelectionOnClick =
			requestedKind === 'move' &&
			!modifiesSelection &&
			!event.altKey &&
			editorSelection.itemIds.includes(id);
		if (modifiesSelection || !editorSelection.itemIds.includes(id))
			applyItemSelection(id, modifiesSelection ? 'toggle' : 'replace');
		else editorSelection.itemId = id;
		// Removing a clip from the selection must not start moving it.
		if (!editorSelection.itemIds.includes(id)) return;
		const item = timelineStore.itemById.get(id);
		if (!item) return;
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) {
			if (collapseSelectionOnClick) applyItemSelection(id, 'replace');
			return;
		}
		// INTENTIONAL DIVERGENCE from FreeCut: Alt+move slips the clip in place instead of
		// duplicate-dragging a copy (FreeCut's use-timeline-drag Alt=copy). The simpler slip
		// matches our tool model (explicit slip/slide tools) and avoids a hidden copy gesture.
		// Duplicate via clipboard copy/paste. Revisit only with a dedicated UX decision.
		const kind = requestedKind === 'move' && event.altKey ? 'slip' : requestedKind;
		if (kind === 'track-push' && trackPushGapBefore(item, timelineStore.items) <= 0) return;
		if ((kind === 'slip' || kind === 'slide') && item.type !== 'video' && item.type !== 'audio')
			return;
		if (isRateStretchKind(kind) && !isRateStretchableType(item)) return;
		const trimKind = kind === 'trim-start' || kind === 'trim-end';
		const wantsRoll = (event.altKey && !event.shiftKey) || (mode === 'roll' && !event.shiftKey);
		const rollingNeighbor = trimKind && wantsRoll ? findRollingNeighbor(item, kind) : null;
		if (trimKind && event.altKey && !rollingNeighbor) return;
		const ripple =
			trimKind &&
			(event.shiftKey || ((timelineStore.rippleTrimEnabled || mode === 'ripple') && !event.altKey));
		let breakingTransitionIds =
			trimKind && !ripple && !rollingNeighbor
				? transitionsStore.list
						.filter((transition) =>
							kind === 'trim-start'
								? transition.toItemId === item.id
								: transition.fromItemId === item.id
						)
						.map((transition) => transition.id)
				: [];
		const beforeSnapshot = captureSnapshot();
		const trackPushPlan =
			kind === 'track-push'
				? createTrackPushGesturePlan({
						anchorId: item.id,
						items: beforeSnapshot.items,
						tracks: beforeSnapshot.tracks,
						transitions: beforeSnapshot.transitions
					})
				: null;
		if (trackPushPlan?.blockedBy) return;
		if (trackPushPlan) breakingTransitionIds = trackPushPlan.breakingTransitionIds;
		const slideNeighbors = kind === 'slide' ? findSlideNeighbors(item) : null;
		breakingTransitionPreviewIds = breakingTransitionIds;
		const editItems = unlockedEditItems(beforeSnapshot);
		const moveSelectionIds = editorSelection.itemIds.includes(id) ? editorSelection.itemIds : [id];
		const synchronizedIds = getSynchronizedLinkedSelection(editItems, moveSelectionIds).map(
			(candidate) => candidate.id
		);
		const rippleDownstreamIds = ripple
			? editItems
					.filter(
						(candidate) =>
							candidate.trackId === item.trackId &&
							candidate.from >= item.from + item.durationInFrames
					)
					.map((candidate) => candidate.id)
			: [];
		const excludedIds = [
			...(trackPushPlan
				? trackPushPlan.shiftedItems.map((candidate) => candidate.id)
				: synchronizedIds),
			...rippleDownstreamIds,
			...(rollingNeighbor ? [rollingNeighbor.id] : []),
			...(slideNeighbors?.left ? [slideNeighbors.left.id] : []),
			...(slideNeighbors?.right ? [slideNeighbors.right.id] : [])
		];
		freezeTimelineIndexes([id, ...excludedIds]);
		event.preventDefault();
		const rowMetrics = kind === 'move' ? measureTrackRows() : null;
		focusTarget?.focus({ preventScroll: true });
		drag = {
			kind,
			id,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			original: item,
			beforeSnapshot,
			editItems,
			selectedItemIds: [...moveSelectionIds],
			snapTargets: snapTargetsFor(excludedIds),
			rollingNeighbor: rollingNeighbor ?? null,
			ripple,
			rippleMoveIds: [],
			breakingTransitionIds,
			baseExcludedIds: [...excludedIds],
			baseBreakingTransitionIds: [...breakingTransitionIds],
			altHeld: event.altKey,
			stretchHandle: rateStretchHandle(kind),
			slideLeft: slideNeighbors?.left ?? null,
			slideRight: slideNeighbors?.right ?? null,
			trackPushPlan,
			trackPushDelta: 0,
			rowTops: rowMetrics?.tops ?? new Map(),
			rowBounds: rowMetrics?.bounds ?? [],
			containerTop: rowMetrics?.containerTop ?? scrollContainerTop,
			originalById:
				kind === 'move' || kind === 'trim-start' || kind === 'trim-end'
					? new Map(beforeSnapshot.items.map((candidate) => [candidate.id, candidate]))
					: new Map(),
			collapseSelectionOnClick,
			activated:
				kind === 'track-push' ||
				kind === 'trim-start' ||
				kind === 'trim-end' ||
				isRateStretchKind(kind),
			latestClientX: event.clientX,
			latestClientY: event.clientY,
			rafId: null
		};
		window.addEventListener('pointermove', onPointerMove);
		window.addEventListener('pointerup', onPointerUp);
		window.addEventListener('pointercancel', onPointerCancel);
		window.addEventListener('blur', cancelClipDrag);
		window.addEventListener('contextmenu', cancelClipDrag, true);
		document.addEventListener('visibilitychange', onDragVisibilityChange);
		window.addEventListener('keydown', onDragKeyDown);
		window.addEventListener('keyup', onDragKeyUp);
	}

	function snapThreshold(): number {
		return calculateAdaptiveSnapThreshold(zoom, pxPerFrame);
	}

	function onPointerMove(event: PointerEvent): void {
		if (!drag || event.pointerId !== drag.pointerId) return;
		if (event.pointerType === 'mouse' && event.buttons === 0) return cancelClipDrag();
		drag.latestClientX = event.clientX;
		drag.latestClientY = event.clientY;
		if (drag.rafId !== null) return;
		drag.rafId = requestAnimationFrame(() => {
			if (!drag) return;
			drag.rafId = null;
			applyPointerFrame(drag.latestClientX);
		});
	}

	function applyPointerFrame(clientX: number): void {
		if (!drag) return;
		const pixelDelta = clientX - drag.startX;
		const pointerDistance =
			drag.kind === 'move'
				? Math.hypot(pixelDelta, drag.latestClientY - drag.startY)
				: Math.abs(pixelDelta);
		if (!drag.activated && pointerDistance < DRAG_THRESHOLD_PIXELS) return;
		drag.activated = true;
		const deltaFrames = pxDeltaToFrames(pixelDelta);
		if (drag.kind === 'track-push' && drag.trackPushPlan) {
			const plan = resolveTrackPush(
				drag.trackPushPlan,
				deltaFrames,
				timelineStore.snapEnabled ? drag.snapTargets : [],
				snapThreshold()
			);
			activeSnapTarget = plan.snapTarget;
			if (plan.delta === drag.trackPushDelta) return;
			drag.trackPushDelta = plan.delta;
			previewMoveItems(plan.moves);
			return;
		}
		if (drag.kind === 'move') {
			const proposed = Math.max(0, drag.original.from + deltaFrames);
			const snap = timelineStore.snapEnabled
				? calculateMoveSnap(
						proposed,
						drag.original.durationInFrames,
						drag.snapTargets,
						snapThreshold()
					)
				: { snappedFrame: proposed, snapTarget: null, didSnap: false };
			const from = Math.max(0, snap.snappedFrame);
			activeSnapTarget = from === snap.snappedFrame ? snap.snapTarget : null;
			const targetTrackId = trackIdAtPoint(clientX, drag.latestClientY) ?? drag.original.trackId;
			const moves = planLinkedMoveGesture(
				drag.original,
				from,
				drag.editItems,
				drag.selectedItemIds,
				{
					trackId: targetTrackId,
					tracks: effectiveMediaTracks(drag.beforeSnapshot.tracks)
				}
			);
			rejectedMove =
				targetTrackId !== drag.original.trackId &&
				moves.find((move) => move.id === drag!.id)?.trackId !== targetTrackId;
			showMoveGhost(moves);
			return;
		}
		if (drag.kind === 'slip') {
			activeSnapTarget = null;
			const updates = planLinkedSlipGesture(
				drag.original,
				deltaFrames,
				drag.editItems,
				fps,
				drag.beforeSnapshot.transitions
			);
			const dragId = drag.id;
			const anchorPatch = updates.find((candidate) => candidate.id === dragId)?.patch;
			const hasSourceChange =
				anchorPatch?.sourceStart !== undefined &&
				anchorPatch.sourceStart !== (drag.original.sourceStart ?? 0);
			if (hasSourceChange) {
				previewUpdateItems(updates);
				ensureEditPreviewPublished();
			} else previewGestureStart();
			return;
		}
		if (drag.kind === 'slide') {
			const plan = planSlideGesture(
				drag.original,
				drag.slideLeft,
				drag.slideRight,
				deltaFrames,
				drag.editItems,
				fps,
				timelineStore.snapEnabled ? drag.snapTargets : [],
				snapThreshold(),
				drag.beforeSnapshot.transitions
			);
			activeSnapTarget = plan.snapTarget;
			const hasSlideChange =
				plan.itemPatch.from !== undefined && plan.itemPatch.from !== drag.original.from;
			if (hasSlideChange) {
				previewUpdateItems([
					{ id: drag.id, patch: plan.itemPatch },
					...(drag.slideLeft && plan.leftPatch
						? [{ id: drag.slideLeft.id, patch: plan.leftPatch }]
						: []),
					...(drag.slideRight && plan.rightPatch
						? [{ id: drag.slideRight.id, patch: plan.rightPatch }]
						: []),
					...(plan.linkedPatches ?? [])
				]);
				ensureEditPreviewPublished();
			} else previewGestureStart();
			return;
		}
		if (isRateStretchKind(drag.kind)) {
			const plan = planRateStretchGesture(
				drag.original,
				drag.stretchHandle,
				deltaFrames,
				drag.editItems,
				fps,
				timelineStore.snapEnabled ? drag.snapTargets : [],
				snapThreshold(),
				drag.beforeSnapshot.transitions
			);
			if (!plan) return;
			activeSnapTarget = plan.snapTarget;
			applyRateStretchFromBaseline({
				baseline: drag.beforeSnapshot,
				anchorId: drag.id,
				handle: drag.stretchHandle,
				anchorPatch: plan.patch,
				linkedPatches: plan.linkedPatches,
				moves: plan.moves,
				ripple: !editorSettings.speedKeepOtherClipsInPlace
			});
			return;
		}
		if (drag.ripple) {
			const handle = drag.kind === 'trim-start' ? 'start' : 'end';
			const plan = planRippleTrimGesture(
				drag.original,
				handle,
				deltaFrames,
				drag.editItems,
				fps,
				timelineStore.snapEnabled ? drag.snapTargets : [],
				snapThreshold(),
				drag.beforeSnapshot.transitions
			);
			activeSnapTarget = plan.snapTarget;
			const hasRippleChange =
				plan.patch.durationInFrames !== undefined &&
				plan.patch.durationInFrames !== drag.original.durationInFrames;
			if (hasRippleChange) {
				previewUpdateItems([
					{ id: drag.id, patch: plan.patch },
					...(plan.linkedPatches ?? []),
					...plan.moves.map((move) => ({
						id: move.id,
						patch: { from: move.from }
					}))
				]);
				drag.rippleMoveIds = plan.moves.map((move) => move.id);
				ensureEditPreviewPublished();
			} else previewGestureStart();
			return;
		}
		if (drag.rollingNeighbor) {
			const left = drag.kind === 'trim-end' ? drag.original : drag.rollingNeighbor;
			const right = drag.kind === 'trim-start' ? drag.original : drag.rollingNeighbor;
			const plan = planRollingTrimGesture(
				left,
				right,
				deltaFrames,
				drag.editItems,
				fps,
				timelineStore.snapEnabled ? drag.snapTargets : [],
				snapThreshold(),
				drag.beforeSnapshot.transitions
			);
			if (plan) {
				const hasRollingChange =
					(plan.leftPatch.durationInFrames !== undefined &&
						plan.leftPatch.durationInFrames !== left.durationInFrames) ||
					(plan.rightPatch.durationInFrames !== undefined &&
						plan.rightPatch.durationInFrames !== right.durationInFrames);
				if (hasRollingChange) {
					activeSnapTarget = plan.snapTarget;
					previewUpdateItems([
						{ id: left.id, patch: plan.leftPatch },
						{ id: right.id, patch: plan.rightPatch },
						...(plan.linkedPatches ?? [])
					]);
					ensureEditPreviewPublished();
				} else {
					activeSnapTarget = plan.snapTarget;
					previewGestureStart();
				}
			}
			return;
		}
		const handle = drag.kind === 'trim-start' ? 'start' : 'end';
		const breakingTransitionIds = drag.breakingTransitionIds;
		const plan = planTrimGesture(
			drag.original,
			handle,
			deltaFrames,
			drag.editItems,
			fps,
			timelineStore.snapEnabled ? drag.snapTargets : [],
			snapThreshold(),
			drag.beforeSnapshot.transitions.filter(
				(transition) => !breakingTransitionIds.includes(transition.id)
			)
		);
		activeSnapTarget = plan.snapTarget;
		showTrimPreview([{ id: drag.id, patch: plan.patch }, ...(plan.linkedPatches ?? [])]);
	}

	/**
	 * The track row under a point using cached row geometry from drag start,
	 * avoiding elementsFromPoint forced hit-test layouts on every pointer move.
	 */
	function trackIdAtPoint(_clientX: number, clientY: number): string | undefined {
		if (!drag || drag.rowBounds.length === 0) return undefined;
		const contentY = clientY - drag.containerTop + (scrollContainer?.scrollTop ?? 0);
		for (let i = 0; i < drag.rowBounds.length; i++) {
			const row = drag.rowBounds[i]!;
			if (contentY >= row.top && contentY < row.bottom) return row.id;
		}
		return undefined;
	}

	function measureTrackRows() {
		const tops = new Map<string, number>();
		const bounds: Array<{ id: string; top: number; bottom: number }> = [];
		const containerTop = scrollContainer
			? scrollContainer.getBoundingClientRect().top
			: scrollContainerTop;
		scrollContainerTop = containerTop;
		for (const row of scrollContainer?.querySelectorAll<HTMLElement>('[data-track]') ?? []) {
			const id = row.dataset.track;
			if (!id) continue;
			const top = row.offsetTop;
			tops.set(id, top);
			bounds.push({ id, top, bottom: top + row.offsetHeight });
		}
		return { tops, bounds, containerTop };
	}

	/** Draws the planned move as a pixel offset; the store changes once on release. */
	function showMoveGhost(moves: Array<{ id: string; from: number; trackId?: string }>): void {
		if (!drag) return;
		pendingMoves = moves;
		const offsets = new Map<string, { x: number; y: number }>();
		const trackIds = new Set<string>();
		let needsPromote = false;
		for (let i = 0; i < moves.length; i++) {
			const move = moves[i]!;
			const original = drag.originalById.get(move.id);
			if (!original) continue;
			const targetTrackId = move.trackId ?? original.trackId;
			offsets.set(move.id, {
				x: (move.from - original.from) * pxPerFrame,
				y: (drag.rowTops.get(targetTrackId) ?? 0) - (drag.rowTops.get(original.trackId) ?? 0)
			});
			trackIds.add(original.trackId);
			if (!needsPromote && !dragPromotedItemIds.includes(move.id)) needsPromote = true;
		}
		if (needsPromote) promoteDragItems(moves.map((move) => move.id));
		moveGhost = { offsets, trackIds };
	}

	/** Draws a plain trim locally without touching timelineStore until release. */
	function showTrimPreview(updates: Array<{ id: string; patch: Partial<TimelineItem> }>): void {
		if (!drag) return;
		pendingTrimUpdates = updates;
		const overrides = new Map<string, TimelineItem>();
		for (let i = 0; i < updates.length; i++) {
			const update = updates[i]!;
			const original = drag.originalById.get(update.id);
			if (!original) continue;
			overrides.set(update.id, { ...original, ...update.patch });
		}
		trimPreviewOverrides = overrides;
	}

	function commandTypeFor(kind: TimelineDragKind, rolling = false, ripple = false): string {
		if (ripple) return 'RIPPLE_EDIT';
		if (rolling) return 'ROLLING_EDIT';
		if (kind === 'track-push') return 'TRACK_PUSH';
		if (kind === 'trim-start') return 'TRIM_ITEM_START';
		if (kind === 'trim-end') return 'TRIM_ITEM_END';
		if (kind === 'slip') return 'SLIP_ITEM';
		if (kind === 'slide') return 'SLIDE_EDIT';
		if (isRateStretchKind(kind)) return 'RATE_STRETCH_ITEM';
		return 'MOVE_ITEMS';
	}

	function finishDrag(cancelled: boolean): void {
		if (!drag) return;
		const completed = drag;
		if (completed.rafId !== null) cancelAnimationFrame(completed.rafId);
		// A move only touches the items it moved, so it knows whether it changed
		// anything without comparing whole snapshots.
		const moved =
			completed.kind === 'move'
				? pendingMoves.filter((move) => {
						const original = completed.originalById.get(move.id);
						return (
							original !== undefined &&
							(original.from !== move.from ||
								(move.trackId !== undefined && move.trackId !== original.trackId))
						);
					})
				: [];
		const trimmedUpdates = pendingTrimUpdates;
		if (cancelled) {
			if (
				timelineStore.items !== completed.beforeSnapshot.items ||
				timelineStore.markers !== completed.beforeSnapshot.markers ||
				transitionsStore.list !== completed.beforeSnapshot.transitions
			) {
				restoreSnapshot(completed.beforeSnapshot);
			}
		} else if (completed.activated && completed.kind === 'move') {
			if (moved.length > 0) timelineStore._moveItems(moved);
		} else if (completed.activated && trimmedUpdates.length > 0) {
			timelineStore._updateItems(trimmedUpdates);
		} else if (completed.activated) {
			timelineStore._commitPreviewItems();
		}
		pendingMoves = [];
		moveGhost = null;
		pendingTrimUpdates = [];
		trimPreviewOverrides = null;
		if (!cancelled && completed.ripple) {
			const current = timelineStore.itemById.get(completed.id);
			const shift = current ? current.durationInFrames - completed.original.durationInFrames : 0;
			if (shift !== 0) {
				pruneOrphanedTransitions();
			}
		}
		if (!cancelled && completed.activated && completed.kind === 'move') pruneInvalidTransitions();
		const completedItem = timelineStore.itemById.get(completed.id);
		const didBoundaryEdit =
			completedItem !== undefined &&
			(completedItem.from !== completed.original.from ||
				completedItem.durationInFrames !== completed.original.durationInFrames);
		if (!cancelled && didBoundaryEdit && completed.breakingTransitionIds.length > 0) {
			const breakingIds = new Set(completed.breakingTransitionIds);
			const previousCount = transitionsStore.list.length;
			transitionsStore.setAll(
				transitionsStore.list.filter((transition) => !breakingIds.has(transition.id))
			);
			const removedCount = previousCount - transitionsStore.list.length;
			if (removedCount > 0) ontransitionbreak(removedCount);
		}
		breakingTransitionPreviewIds = [];
		editPreviewStore.clear();
		// A click that never crossed the drag threshold applied no edit.
		if (
			!cancelled &&
			completed.activated &&
			(completed.kind === 'move'
				? moved.length > 0 || transitionsStore.list !== completed.beforeSnapshot.transitions
				: !snapshotsEqual(completed.beforeSnapshot, captureSnapshot()))
		) {
			commandHistory.addUndoEntry(
				{
					type: commandTypeFor(completed.kind, completed.rollingNeighbor !== null, completed.ripple)
				},
				completed.beforeSnapshot
			);
			onedit();
		}
		if (!cancelled && rejectedMove)
			showToast(m.video_editor_media_placement_unavailable(), 'error');
		rejectedMove = false;
		drag = null;
		releaseTimelineIndexes();
		activeSnapTarget = null;
		window.removeEventListener('pointermove', onPointerMove);
		window.removeEventListener('pointerup', onPointerUp);
		window.removeEventListener('pointercancel', onPointerCancel);
		window.removeEventListener('blur', cancelClipDrag);
		window.removeEventListener('contextmenu', cancelClipDrag, true);
		document.removeEventListener('visibilitychange', onDragVisibilityChange);
		window.removeEventListener('keydown', onDragKeyDown);
		window.removeEventListener('keyup', onDragKeyUp);
	}

	function onPointerUp(event: PointerEvent): void {
		if (!drag || event.pointerId !== drag.pointerId) return;
		if (drag.rafId !== null) {
			cancelAnimationFrame(drag.rafId);
			drag.rafId = null;
		}
		drag.latestClientY = event.clientY;
		applyPointerFrame(event.clientX);
		if (!drag.activated && drag.collapseSelectionOnClick) applyItemSelection(drag.id, 'replace');
		finishDrag(false);
	}

	function onPointerCancel(event: PointerEvent): void {
		if (drag && event.pointerId === drag.pointerId) cancelClipDrag();
	}

	function cancelClipDrag(): void {
		finishDrag(true);
	}

	function onDragVisibilityChange(): void {
		if (document.hidden) cancelClipDrag();
	}

	function setRippleMode(enabled: boolean): void {
		if (
			!drag ||
			(drag.kind !== 'trim-start' && drag.kind !== 'trim-end') ||
			drag.breakingTransitionIds.length > 0 ||
			drag.ripple === enabled
		)
			return;
		// FreeCut precedence: Shift (ripple) wins over Alt (rolling) while held.
		if (enabled) {
			setRollingMode(false);
			pendingTrimUpdates = [];
			trimPreviewOverrides = null;
		}
		if (!enabled && drag.rippleMoveIds.length > 0) {
			const originalById = new Map(drag.editItems.map((item) => [item.id, item]));
			previewMoveItems(
				drag.rippleMoveIds.flatMap((id) => {
					const original = originalById.get(id);
					return original ? [{ id, from: original.from }] : [];
				})
			);
			drag.rippleMoveIds = [];
		}
		drag.ripple = enabled;
		if (!enabled) {
			// Releasing Shift while Alt is still held morphs back to a rolling edit,
			// mirroring FreeCut's per-frame Alt && !Shift rolling check.
			if (drag.altHeld) setRollingMode(true);
		}
		applyPointerFrame(drag.latestClientX);
	}

	/**
	 * Rolling neighbor resolved from the drag's frozen snapshot instead of the live
	 * range indexes, which already carry the current mode's preview offsets.
	 */
	function findRollingNeighborInItems(
		items: readonly TimelineItem[],
		item: TimelineItem,
		kind: TimelineDragKind
	): TimelineItem | null {
		if (kind === 'trim-end') {
			const end = item.from + item.durationInFrames;
			return (
				items.find(
					(candidate) =>
						candidate.id !== item.id && candidate.trackId === item.trackId && candidate.from === end
				) ?? null
			);
		}
		if (kind === 'trim-start') {
			return (
				items.find(
					(candidate) =>
						candidate.id !== item.id &&
						candidate.trackId === item.trackId &&
						candidate.from + candidate.durationInFrames === item.from
				) ?? null
			);
		}
		return null;
	}

	/**
	 * Mid-drag Alt morph between plain trim and rolling edit, ported from FreeCut's
	 * per-frame Alt && !Shift rolling check in use-timeline-trim. All edit branches
	 * publish absolute patches derived from the frozen drag snapshots, so switching
	 * modes only needs the rolling neighbor restored (via a zero-delta rolling plan
	 * that reproduces the exact patch key set) plus the suspended
	 * plain-trim transition breaks and snap exclusions swapped back.
	 */
	function setRollingMode(enabled: boolean): void {
		if (!drag || (drag.kind !== 'trim-start' && drag.kind !== 'trim-end')) return;
		if (enabled) {
			if (drag.rollingNeighbor || drag.ripple) return;
			const neighbor = findRollingNeighborInItems(
				drag.beforeSnapshot.items,
				drag.original,
				drag.kind
			);
			if (!neighbor) return;
			pendingTrimUpdates = [];
			trimPreviewOverrides = null;
			drag.rollingNeighbor = neighbor;
			drag.breakingTransitionIds = [];
			breakingTransitionPreviewIds = [];
			drag.snapTargets = snapTargetsFor([...drag.baseExcludedIds, neighbor.id]);
		} else {
			if (!drag.rollingNeighbor) return;
			const left = drag.kind === 'trim-end' ? drag.original : drag.rollingNeighbor;
			const right = drag.kind === 'trim-start' ? drag.original : drag.rollingNeighbor;
			const reset = planRollingTrimGesture(
				left,
				right,
				0,
				drag.editItems,
				fps,
				drag.snapTargets,
				snapThreshold(),
				drag.beforeSnapshot.transitions
			);
			if (reset) {
				previewUpdateItems([
					{ id: left.id, patch: reset.leftPatch },
					{ id: right.id, patch: reset.rightPatch },
					...(reset.linkedPatches ?? [])
				]);
			}
			drag.rollingNeighbor = null;
			drag.breakingTransitionIds = [...drag.baseBreakingTransitionIds];
			breakingTransitionPreviewIds = [...drag.breakingTransitionIds];
			drag.snapTargets = snapTargetsFor(drag.baseExcludedIds);
		}
		applyPointerFrame(drag.latestClientX);
	}

	function onDragKeyDown(event: KeyboardEvent): void {
		if (event.key === 'Shift') {
			setRippleMode(true);
			return;
		}
		if (event.key === 'Alt') {
			if (drag) drag.altHeld = true;
			setRollingMode(true);
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			finishDrag(true);
		}
	}

	function onDragKeyUp(event: KeyboardEvent): void {
		if (event.key === 'Shift') setRippleMode(timelineStore.rippleTrimEnabled && !drag?.altHeld);
		if (event.key === 'Alt') {
			if (drag) drag.altHeld = false;
			setRollingMode(false);
		}
	}

	function applyKeyboardEdit(
		event: KeyboardEvent,
		item: TimelineItem,
		kind: TimelineDragKind
	): void {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) return;
		if (kind === 'track-push' && trackPushGapBefore(item, timelineStore.items) <= 0) return;
		event.preventDefault();
		event.stopPropagation();
		const direction = event.key === 'ArrowLeft' ? -1 : 1;
		const delta = direction * (event.shiftKey ? 10 : 1);
		const before = captureSnapshot();
		const editItems = unlockedEditItems(before);
		if (kind === 'track-push') {
			const gesture = createTrackPushGesturePlan({
				anchorId: item.id,
				items: before.items,
				tracks: before.tracks,
				transitions: before.transitions
			});
			const plan = resolveTrackPush(gesture, delta);
			if (plan.delta !== 0) {
				timelineStore._moveItems(plan.moves);
				if (gesture.breakingTransitionIds.length > 0) {
					const breakingIds = new Set(gesture.breakingTransitionIds);
					const previousCount = transitionsStore.list.length;
					transitionsStore.setAll(
						transitionsStore.list.filter((transition) => !breakingIds.has(transition.id))
					);
					const removedCount = previousCount - transitionsStore.list.length;
					if (removedCount > 0) ontransitionbreak(removedCount);
				}
			}
		} else if (kind === 'move') {
			timelineStore._moveItems(
				planLinkedMoveGesture(
					item,
					Math.max(0, item.from + delta),
					editItems,
					editorSelection.itemIds.includes(item.id) ? editorSelection.itemIds : [item.id]
				)
			);
		} else if (kind === 'slip') {
			const updates = planLinkedSlipGesture(item, delta, editItems, fps, before.transitions);
			if (updates.length > 0) timelineStore._updateItems(updates);
		} else if (kind === 'slide') {
			const { left, right } = findSlideNeighbors(item);
			const plan = planSlideGesture(
				item,
				left,
				right,
				delta,
				editItems,
				fps,
				[],
				1,
				before.transitions
			);
			timelineStore._updateItems([
				{ id: item.id, patch: plan.itemPatch },
				...(left && plan.leftPatch ? [{ id: left.id, patch: plan.leftPatch }] : []),
				...(right && plan.rightPatch ? [{ id: right.id, patch: plan.rightPatch }] : []),
				...(plan.linkedPatches ?? [])
			]);
		} else if (isRateStretchKind(kind)) {
			const handle = rateStretchHandle(kind);
			const plan = planRateStretchGesture(
				item,
				handle,
				delta,
				editItems,
				fps,
				[],
				1,
				before.transitions
			);
			if (plan) {
				applyRateStretchFromBaseline({
					baseline: before,
					anchorId: item.id,
					handle,
					anchorPatch: plan.patch,
					linkedPatches: plan.linkedPatches,
					moves: plan.moves,
					ripple: !editorSettings.speedKeepOtherClipsInPlace
				});
			}
		} else if (event.altKey) {
			const neighbor = findRollingNeighbor(item, kind);
			if (!neighbor) return;
			const left = kind === 'trim-end' ? item : neighbor;
			const right = kind === 'trim-start' ? item : neighbor;
			const plan = planRollingTrimGesture(
				left,
				right,
				delta,
				editItems,
				fps,
				[],
				1,
				before.transitions
			);
			if (plan) {
				timelineStore._updateItems([
					{ id: left.id, patch: plan.leftPatch },
					{ id: right.id, patch: plan.rightPatch },
					...(plan.linkedPatches ?? [])
				]);
			}
		} else {
			const plan = planTrimGesture(
				item,
				kind === 'trim-start' ? 'start' : 'end',
				delta,
				editItems,
				fps,
				[],
				1,
				before.transitions
			);
			timelineStore._updateItems([
				{ id: item.id, patch: plan.patch },
				...(plan.linkedPatches ?? [])
			]);
		}
		if (!snapshotsEqual(before, captureSnapshot())) {
			commandHistory.addUndoEntry({ type: commandTypeFor(kind, event.altKey) }, before);
			onedit();
		}
	}

	function selectTrack(event: MouseEvent, trackId: string): void {
		const track = timelineStore.tracks.find((candidate) => candidate.id === trackId);
		if (!track) return;
		const ids = isTrackGroup(track)
			? trackChildren(timelineStore.tracks, track.id).map((childTrack) => childTrack.id)
			: [track.id];
		if (event.shiftKey || event.metaKey || event.ctrlKey) {
			const next = new Set(selectedTrackIds);
			const removing = ids.every((id) => next.has(id));
			for (const id of ids) {
				if (removing) next.delete(id);
				else next.add(id);
			}
			selectedTrackIds = [...next];
			return;
		}
		selectedTrackIds = ids;
	}

	function requestDeleteGroup(trackId: string): void {
		const group = timelineStore.tracks.find((track) => track.id === trackId && isTrackGroup(track));
		if (!group) return;
		deleteGroupTarget = {
			id: group.id,
			name: group.name,
			trackCount: trackChildren(timelineStore.tracks, group.id).length
		};
		deleteGroupDialogOpen = true;
	}

	function beginEditPreview(): void {
		if (!drag) return;
		const ids: string[] = [drag.id];
		if (drag.rollingNeighbor) ids.push(drag.rollingNeighbor.id);
		if (drag.slideLeft) ids.push(drag.slideLeft.id);
		if (drag.slideRight) ids.push(drag.slideRight.id);
		const baseline = buildBaselineMap(drag.beforeSnapshot.items, ids);
		if (drag.rollingNeighbor) {
			const left = drag.kind === 'trim-end' ? drag.original : drag.rollingNeighbor;
			const right = drag.kind === 'trim-start' ? drag.original : drag.rollingNeighbor;
			editPreviewStore.begin({
				kind: 'rolling',
				anchorId: drag.id,
				leftId: left.id,
				rightId: right.id,
				baseline
			});
			return;
		}
		if (drag.ripple) {
			editPreviewStore.begin({
				kind: 'ripple',
				anchorId: drag.id,
				handle: drag.kind === 'trim-start' ? 'start' : 'end',
				baseline
			});
			return;
		}
		if (drag.kind === 'slip') {
			editPreviewStore.begin({ kind: 'slip', anchorId: drag.id, baseline });
			return;
		}
		if (drag.kind === 'slide') {
			editPreviewStore.begin({
				kind: 'slide',
				anchorId: drag.id,
				leftId: drag.slideLeft?.id ?? null,
				rightId: drag.slideRight?.id ?? null,
				baseline
			});
		}
	}

	function bumpEditPreview(): void {
		if (editPreviewStore.current) editPreviewStore.bump();
	}

	/** Dragged back to where it began: the clips go back too, so letting go changes nothing. */
	function previewGestureStart(): void {
		if (!drag || timelineStore.itemById.get(drag.id) === drag.original) return;
		timelineStore._setItems(drag.beforeSnapshot.items);
		bumpEditPreview();
	}

	function ensureEditPreviewPublished(): void {
		if (editPreviewStore.current) bumpEditPreview();
		else beginEditPreview();
	}

	function editTrack(action: () => boolean, sound?: 'toggleOn' | 'toggleOff'): void {
		if (!action()) return;
		onedit();
		if (sound) emitEditorSound(sound, editorSession.clock.isPlaying);
	}

	function closeContextGap(): void {
		if (timelineContextTarget?.kind !== 'space' || !timelineContextTarget.trackId) return;
		const { trackId, frame } = timelineContextTarget;
		void editorCommands.invoke('gap.close', { trackId, frame });
	}

	function closeTrackGaps(trackId: string): void {
		if (closeAllGapsOnTrack(trackId)) onedit();
	}

	function removeEmptyTracksFrom(trackId: string): void {
		const removedIds = new Set(removeEmptyTracks(trackId));
		if (removedIds.size === 0) return;
		selectedTrackIds = selectedTrackIds.filter((id) => !removedIds.has(id));
		onedit();
	}

	/** Right-click or "..." on a header selects the track (or the group's tracks) first. */
	function selectTrackForMenu(track: TimelineTrack): void {
		const ids = isTrackGroup(track)
			? trackChildren(timelineStore.tracks, track.id).map((childTrack) => childTrack.id)
			: [track.id];
		if (!ids.every((id) => selectedTrackIds.includes(id))) selectedTrackIds = ids;
	}

	function trackGroupIds(trackId: string): string[] {
		return selectedTrackIds.includes(trackId) ? selectedTrackIds : [...selectedTrackIds, trackId];
	}

	onDestroy(() => {
		if (mixerOpen) onmixerlayoutchange(false, mixerHeight);
		drops.clearMediaDropPreview(true);
		clearActiveMediaDrag();
		clearHoverPreview();
		editPreviewStore.clear();
		if (drag) finishDrag(true);
		audio.finishAudioVolumeDrag(true);
		if (transitionResize) finishTransitionResize(true);
		if (marquee) cancelMarquee();
		if (rulerScrub) cancelRulerScrub();
		if (trackHeightResize) completeTrackHeightResize(true);
		markers.completeMarkerDrag(true);
		if (audioSkimStopTimer) clearTimeout(audioSkimStopTimer);
		if (timelineZoomAnimationFrame !== null) cancelAnimationFrame(timelineZoomAnimationFrame);
		if (timelineViewportAnimationFrame !== null)
			cancelAnimationFrame(timelineViewportAnimationFrame);
		audioSkimController.dispose();
		drops.clearEffectDropPreview();
		clearEffectDragData();
		tiles.dispose();
	});

	function zoomFrameLimit(): number {
		return Math.max(fps * 10, timelineStore.maxItemEndFrame);
	}

	function cancelQueuedTimelineZoom(): void {
		queuedTimelineZoom = null;
		if (timelineZoomAnimationFrame === null) return;
		cancelAnimationFrame(timelineZoomAnimationFrame);
		timelineZoomAnimationFrame = null;
	}

	function applyTimelineZoom(level: number, anchor: TimelineZoomAnchor): void {
		editorSession.markUserActivity();
		cancelQueuedTimelineZoom();
		const nextLevel = clampTimelineZoom(level);
		const nextScrollLeft = anchoredTimelineScrollLeft({
			anchor,
			nextZoomLevel: nextLevel,
			headerWidth: TRACK_HEADER_WIDTH
		});
		// Update zoom, viewport scroll and store scroll together so Svelte renders
		// once for the target window instead of rendering twice per zoom step.
		timelineViewport = { scrollLeft: nextScrollLeft, width: timelineViewport.width };
		timelineStore._setZoomLevel(nextLevel);
		timelineStore._setScrollPosition(nextScrollLeft);
	}

	function scrollTimelineFromNavigator(nextScrollLeft: number): void {
		if (!scrollContainer) return;
		cancelQueuedTimelineZoom();
		clearHoverPreview();
		scrollContainer.scrollLeft = Math.max(0, nextScrollLeft);
		scheduleTimelineViewportUpdate();
	}

	function zoomTimelineFromNavigator(level: number, nextScrollLeft: number): void {
		cancelQueuedTimelineZoom();
		clearHoverPreview();
		timelineStore._setZoomLevel(clampTimelineZoom(level));
		queueMicrotask(() => scrollTimelineFromNavigator(nextScrollLeft));
	}

	function playheadAnchor(): TimelineZoomAnchor {
		return playheadZoomAnchor({
			frame: timelineStore.currentFrame,
			zoomLevel: zoom,
			scrollLeft: scrollContainer?.scrollLeft ?? 0,
			headerWidth: TRACK_HEADER_WIDTH,
			maxFrame: zoomFrameLimit()
		});
	}

	function zoomBy(factor: number): void {
		applyTimelineZoom(zoom * factor, playheadAnchor());
	}

	function changeTimelineZoomFromSlider(position: number): void {
		// The range snaps to its step; ignore sub-step echoes so buttons, wheel
		// input and restored project zoom remain exact.
		if (Math.abs(position - timelineZoomToSlider(zoom)) <= 0.000_51) return;
		applyTimelineZoom(timelineSliderToZoom(position), playheadAnchor());
	}

	function zoomToFit(): void {
		if (!scrollContainer) return;
		cancelQueuedTimelineZoom();
		const level = timelineZoomToFit({
			viewportWidth: scrollContainer.clientWidth,
			headerWidth: TRACK_HEADER_WIDTH,
			durationInFrames: timelineStore.maxItemEndFrame,
			fps
		});
		timelineStore._setZoomLevel(level);
		scrollContainer.scrollLeft = 0;
	}

	function zoomTo100(): void {
		if (!scrollContainer) {
			timelineStore._setZoomLevel(1);
			return;
		}
		cancelQueuedTimelineZoom();
		if (lastTimelinePointerScreenX !== null) {
			applyTimelineZoom(
				1,
				cursorZoomAnchor({
					zoomLevel: zoom,
					pointerScreenX: lastTimelinePointerScreenX,
					scrollLeft: scrollContainer.scrollLeft,
					headerWidth: TRACK_HEADER_WIDTH,
					maxFrame: zoomFrameLimit()
				})
			);
			return;
		}
		timelineStore._setZoomLevel(1);
		const scrollLeft = centeredTimelineScrollLeft({
			frame: timelineStore.currentFrame,
			zoomLevel: 1,
			viewportWidth: scrollContainer.clientWidth,
			headerWidth: TRACK_HEADER_WIDTH
		});
		queueMicrotask(() => {
			if (scrollContainer) scrollContainer.scrollLeft = scrollLeft;
		});
	}

	function rememberTimelinePointer(event: PointerEvent): void {
		if (!scrollContainer) return;
		if (
			event.buttons !== 0 ||
			drag ||
			marquee ||
			rulerScrub ||
			transitionResize ||
			trackHeightResize ||
			markers.markerDrag
		) {
			return;
		}
		lastTimelinePointerScreenX = event.clientX - scrollContainerLeft;
		scheduleHoverPreview(event);
	}

	function forgetTimelinePointer(): void {
		lastTimelinePointerScreenX = null;
		clearHoverPreview();
	}

	function hoverPreviewSuppressed(event?: PointerEvent): boolean {
		return (
			editorSession.clock.isPlaying ||
			timelineStore.seekLocked ||
			Boolean(event && (event.buttons !== 0 || event.pointerType === 'touch')) ||
			Boolean(
				drag ||
				rulerScrub ||
				transitionResize ||
				marquee ||
				trackHeightResize ||
				markers.markerDrag ||
				drops.mediaDropPreview ||
				drops.effectDropTargetIds.length > 0 ||
				drops.transitionDropPreview ||
				drops.sceneDropPreview ||
				deleteGroupDialogOpen ||
				bentoLayoutOpen ||
				clearKeyframesDialogOpen
			)
		);
	}

	function clearHoverPreview(): void {
		pendingHoverPreviewClientX = null;
		hoveredTimelineItemId = null;
		if (hoverPreviewAnimationFrame !== null) {
			cancelAnimationFrame(hoverPreviewAnimationFrame);
			hoverPreviewAnimationFrame = null;
		}
		timelinePreviewScrub.clear();
	}

	function flushHoverPreview(): void {
		hoverPreviewAnimationFrame = null;
		const clientX = pendingHoverPreviewClientX;
		pendingHoverPreviewClientX = null;
		if (clientX === null || hoverPreviewSuppressed() || !scrollContainer) {
			timelinePreviewScrub.clear();
			return;
		}
		const rect = scrollContainer.getBoundingClientRect();
		if (clientX < rect.left + TRACK_HEADER_WIDTH || clientX > rect.right) {
			timelinePreviewScrub.clear();
			return;
		}
		const frame = frameFromClientX(clientX);
		if (frame === undefined) return;
		timelinePreviewScrub.setFrame(Math.min(frame, Math.max(0, timelineStore.maxItemEndFrame)));
	}

	function scheduleHoverPreview(event: PointerEvent): void {
		if (hoverPreviewSuppressed(event)) {
			clearHoverPreview();
			return;
		}
		const target = event.target instanceof Element ? event.target : null;
		hoveredTimelineItemId =
			target?.closest<HTMLElement>('[data-timeline-item-id]')?.dataset.timelineItemId ?? null;
		pendingHoverPreviewClientX = event.clientX;
		if (hoverPreviewAnimationFrame === null) {
			hoverPreviewAnimationFrame = requestAnimationFrame(flushHoverPreview);
		}
	}

	function flushQueuedTimelineZoom(): void {
		timelineZoomAnimationFrame = null;
		const queued = queuedTimelineZoom;
		queuedTimelineZoom = null;
		if (!queued) return;
		timelineViewport = { scrollLeft: queued.scrollLeft, width: timelineViewport.width };
		timelineStore._setZoomLevel(queued.level);
		timelineStore._setScrollPosition(queued.scrollLeft);
	}

	function onTimelineWheel(event: WheelEvent): void {
		if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0 || !scrollContainer) return;
		editorSession.markUserActivity();
		event.preventDefault();
		clearHoverPreview();
		const pointerScreenX = event.clientX - scrollContainerLeft;
		lastTimelinePointerScreenX = pointerScreenX;
		const baseLevel = queuedTimelineZoom?.level ?? zoom;
		const baseScrollLeft = queuedTimelineZoom?.scrollLeft ?? timelineViewport.scrollLeft;
		const anchor = cursorZoomAnchor({
			zoomLevel: baseLevel,
			pointerScreenX,
			scrollLeft: baseScrollLeft,
			headerWidth: TRACK_HEADER_WIDTH,
			maxFrame: zoomFrameLimit()
		});
		const level = clampTimelineZoom(
			event.deltaY < 0 ? baseLevel * TIMELINE_ZOOM_STEP : baseLevel / TIMELINE_ZOOM_STEP
		);
		queuedTimelineZoom = {
			level,
			scrollLeft: anchoredTimelineScrollLeft({
				anchor,
				nextZoomLevel: level,
				headerWidth: TRACK_HEADER_WIDTH
			})
		};
		if (timelineZoomAnimationFrame === null) {
			timelineZoomAnimationFrame = requestAnimationFrame(flushQueuedTimelineZoom);
		}
	}

	const selectedItem = $derived(
		editorSelection.itemId ? timelineStore.itemById.get(editorSelection.itemId) : undefined
	);
	const itemMenuOpen = $derived(timelineContextTarget?.kind === 'items');
	const clearKeyframeDialogOptions = $derived.by(() => {
		if (!itemMenuOpen && !clearKeyframesDialogOpen) return [];
		const grouped = new Map<
			KeyframeClearProperty,
			{ value: KeyframeClearProperty; label: string; keyframeCount: number }
		>();
		for (const itemId of editorSelection.itemIds) {
			const item = timelineStore.itemById.get(itemId);
			if (!item || isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) continue;
			for (const option of keyframeClearOptions(item)) {
				const current = grouped.get(option.property);
				if (current) {
					current.keyframeCount += option.keyframeCount;
					continue;
				}
				grouped.set(option.property, {
					value: option.property,
					label: clearKeyframePropertyLabel(item, option.property),
					keyframeCount: option.keyframeCount
				});
			}
		}
		return [...grouped.values()].toSorted((left, right) => left.label.localeCompare(right.label));
	});
	const lockedAnimatedSelectionCount = $derived(
		!itemMenuOpen && !clearKeyframesDialogOpen
			? 0
			: editorSelection.itemIds.filter((itemId) => {
					const item = timelineStore.itemById.get(itemId);
					return (
						item !== undefined &&
						isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) &&
						keyframeClearOptions(item).length > 0
					);
				}).length
	);
	const clearableKeyframeCount = $derived(
		clearKeyframeDialogOptions.reduce((total, option) => total + option.keyframeCount, 0)
	);
	const canLinkSelectedItems = $derived(
		itemMenuOpen ? canLinkSelection(timelineStore.items, editorSelection.itemIds) : false
	);
	const canUnlinkSelectedItems = $derived(
		itemMenuOpen
			? editorSelection.itemIds.some(
					(id) => timelineStore.itemById.get(id)?.linkedGroupId !== undefined
				)
			: false
	);
	const contextSpaceGap = $derived.by(() => {
		if (timelineContextTarget?.kind !== 'space' || !timelineContextTarget.trackId) return null;
		return findTrackGapAtFrame(
			timelineStore.items,
			timelineContextTarget.trackId,
			timelineContextTarget.frame
		);
	});
	const contextSpaceGapCanClose = $derived(
		contextSpaceGap !== null &&
			timelineContextTarget?.kind === 'space' &&
			timelineContextTarget.trackId !== null &&
			canCloseGapAtPosition(timelineContextTarget.trackId, timelineContextTarget.frame)
	);
	const contextTransition = $derived.by(() => {
		const target = timelineContextTarget;
		return target?.kind === 'transition'
			? transitionsStore.list.find((transition) => transition.id === target.transitionId)
			: undefined;
	});
	const contextMarker = $derived.by(() => {
		const target = timelineContextTarget;
		return target?.kind === 'marker'
			? timelineStore.markers.find((marker) => marker.id === target.markerId)
			: undefined;
	});
	const canJoinSelectedItems = $derived.by(() => {
		if (!itemMenuOpen) return false;
		const lockedTrackIds = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const groups = new Map<string, TimelineItem[]>();
		for (const id of editorSelection.itemIds) {
			const item = timelineStore.itemById.get(id);
			if (!item || lockedTrackIds.has(item.trackId)) continue;
			const key = `${item.trackId}\u0000${item.type}`;
			const group = groups.get(key) ?? [];
			group.push(item);
			groups.set(key, group);
		}
		return [...groups.values()].some(canJoinMultipleItems);
	});
	const captionConsolidationTarget = $derived.by<CaptionConsolidationOptions | null>(() => {
		if (!itemMenuOpen) return null;
		const lockedTrackIds = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const selected = editorSelection.itemIds
			.map((id) => timelineStore.itemById.get(id))
			.filter((item): item is TimelineItem => item !== undefined);
		const sourceClip = selected.find(
			(item) =>
				(item.type === 'video' || item.type === 'audio') &&
				!item.isReversed &&
				timelineStore.items.some(
					(candidate) =>
						candidate.type === 'text' &&
						!lockedTrackIds.has(candidate.trackId) &&
						(candidate.captionSource?.type === 'subtitle-import' ||
							candidate.captionSource?.type === 'embedded-subtitles') &&
						candidate.captionSource.clipId === item.id
				)
		);
		if (sourceClip) return { clipId: sourceClip.id };

		const itemIds = selected
			.filter(
				(item) =>
					item.type === 'text' &&
					!lockedTrackIds.has(item.trackId) &&
					(item.captionSource?.type === 'subtitle-import' ||
						item.captionSource?.type === 'embedded-subtitles')
			)
			.map((item) => item.id);
		return itemIds.length > 0 ? { itemIds } : null;
	});
	const canFreezeSelectedItem = $derived.by(() => {
		if (!itemMenuOpen) return false;
		if (!selectedItem || selectedItem.type !== 'video') return false;
		if (isTrackEffectivelyLocked(selectedItem.trackId, timelineStore.tracks)) return false;
		const frame = timelineStore.currentFrame;
		return (
			frame > selectedItem.from &&
			frame < selectedItem.from + selectedItem.durationInFrames &&
			!transitionsStore.at(selectedItem, frame - selectedItem.from)
		);
	});
	const bentoEligibleIds = $derived(
		itemMenuOpen || bentoLayoutOpen ? eligibleBentoItemIds(editorSelection.itemIds) : []
	);
	const pathVertexSelection = $derived(
		selectedItem ? pathVertexSelectionStore.forItem(selectedItem.id) : null
	);
	const availableKeyframeProperties = $derived(
		selectedItem
			? visiblePathVertexProperties(getAnimatablePropertiesForItem(selectedItem), {
					itemKeyframes: selectedItem.keyframes,
					selectedVertexIndices: pathVertexSelection?.indices,
					showAllVertices: pathVertexSelection?.showAll
				})
			: []
	);

	onMount(() =>
		editorCommands.register([placementCommand], {
			surface: {
				scope: 'timeline',
				isActive: () => mediaPlacement.request !== null && drops.mediaDropPreview !== null
			}
		})
	);
	onMount(() => editorCommands.register(panelCommands));
	onMount(() =>
		editorCommands.register([keyboardMoveCommand], {
			surface: { scope: 'timeline', isActive: () => timelineTool.keyboardMoveItemId !== null }
		})
	);

	// The first clip placed on an empty sequence zooms the timeline to fit.
	let timelineWasEmpty = timelineStore.maxItemEndFrame === 0;
	$effect(() => {
		const empty = timelineStore.maxItemEndFrame === 0;
		if (timelineWasEmpty && !empty) untrack(() => requestAnimationFrame(zoomToFit));
		timelineWasEmpty = empty;
	});

	onMount(() => {
		if (!scrollContainer) return;
		scrollContainer.scrollLeft = timelineStore.scrollPosition;
		measureContainerBounds();
		updateTimelineViewport();
		const observer = new ResizeObserver(() => {
			measureContainerBounds();
			scheduleTimelineViewportUpdate();
		});
		observer.observe(scrollContainer);
		return () => observer.disconnect();
	});

	function clearKeyframePropertyLabel(item: TimelineItem, property: KeyframeClearProperty): string {
		if (property === 'position') return m.video_editor_property_position();
		if (property === 'scale') return m.common_scale();
		if (property === 'anchor') return m.video_editor_property_anchor();
		const label = effectPropertyLabel(item, property) ?? editorPropertyLabel(item, property);
		return `${label.slice(0, 1).toLocaleUpperCase()}${label.slice(1)}`;
	}

	function openClearKeyframesDialog(): void {
		const hasClearable = editorSelection.itemIds.some((itemId) => {
			const item = timelineStore.itemById.get(itemId);
			return (
				item !== undefined &&
				!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) &&
				keyframeClearOptions(item).length > 0
			);
		});
		if (!hasClearable) return;
		clearKeyframesDialogOpen = true;
	}
</script>

<div class="flex size-full min-h-0 flex-col" bind:clientHeight={panelHeight}>
	<TimelineToolbar
		{zoom}
		hint={keyboardMoveHint ?? toolbarHint}
		{mixerOpen}
		keyframesOpen={keyframeSheet.open && selectedItem !== undefined}
		keyframesDisabledReason={selectedItem ? null : m.video_editor_command_reason_select_clip()}
		onzoomslider={changeTimelineZoomFromSlider}
		onfit={zoomToFit}
		ontogglemixer={toggleMixer}
		ontogglekeyframes={() => void editorCommands.invoke('keyframes.toggleEditor')}
		onaddmarker={() => markers.addMarkerAtPlayhead()}
		onselectmarker={(marker) => markers.selectMarker(marker)}
		{onedit}
	/>
	<DestructiveConfirmDialog
		bind:open={deleteGroupDialogOpen}
		title={m.video_editor_track_group_delete_title()}
		description={m.video_editor_track_group_delete_body({
			name: deleteGroupTarget?.name ?? '',
			count: deleteGroupTarget?.trackCount ?? 0
		})}
		confirmLabel={m.video_editor_track_group_delete()}
		onConfirm={() => {
			const target = deleteGroupTarget;
			const removedTrackIds = target
				? new Set(trackChildren(timelineStore.tracks, target.id).map((track) => track.id))
				: new Set<string>();
			deleteGroupTarget = null;
			if (!target || !removeTrackGroupWithContents(target.id)) {
				return { ok: false, message: m.video_editor_track_group_delete_failed() };
			}
			selectedTrackIds = selectedTrackIds.filter((id) =>
				mediaTracks(timelineStore.tracks).some((track) => track.id === id)
			);
			editorSelection.itemIds = editorSelection.itemIds.filter((id) => {
				const item = timelineStore.itemById.get(id);
				return item ? !removedTrackIds.has(item.trackId) : false;
			});
			if (editorSelection.itemId && !timelineStore.itemById.has(editorSelection.itemId))
				editorSelection.itemId = null;
			onedit();
			return { ok: true };
		}}
	/>

	<BentoLayoutDialog
		bind:open={bentoLayoutOpen}
		itemIds={bentoEligibleIds}
		{canvasWidth}
		{canvasHeight}
		onapplied={() => onedit()}
	/>

	{#if repeatOpen}
		{#await import('./repeat-selection-dialog.svelte') then { default: RepeatSelectionDialog }}
			<RepeatSelectionDialog bind:open={repeatOpen} itemIds={editorSelection.ids} />
		{/await}
	{/if}

	<ClearKeyframesDialog
		bind:open={clearKeyframesDialogOpen}
		itemIds={editorSelection.itemIds}
		options={clearKeyframeDialogOptions}
		lockedItemCount={lockedAnimatedSelectionCount}
		oncleared={(result) => {
			if (result.keyframesRemoved === 0) return;
			onedit();
			emitEditorSound('confirm', editorSession.clock.isPlaying);
		}}
	/>

	<div class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
		{#if selectedMarker || mixerOpen}
			<div class="max-h-1/2 shrink-0 overflow-y-auto {mixerOpen ? 'min-h-24' : 'min-h-9'}">
				{#if selectedMarker}
					<div
						class="flex min-h-9 max-w-full items-center gap-2 overflow-x-auto border-t border-[var(--video-editor-border)] px-3 py-1 text-xs"
					>
						<span style={`color:${selectedMarker.color}`} class="inline-flex shrink-0">
							<ProtectedIcon icon="editor-marker" class="size-3.5" />
						</span>
						<span class="shrink-0 font-medium text-[var(--video-editor-text)]">
							{markers.markerName(selectedMarker)}
						</span>
						<label class="flex items-center gap-1 text-[var(--video-editor-muted)]">
							{m.video_editor_marker_label()}
							<Input
								size="xs"
								class="w-44"
								data-marker-label-input
								value={markers.markerLabelDraft}
								oninput={(event) => (markers.markerLabelDraft = event.currentTarget.value)}
								onblur={() =>
									markers.commitMarkerPatch(selectedMarker, {
										label: markers.markerLabelDraft.trim()
									})}
								onkeydown={(event) => {
									if (event.key === 'Enter') event.currentTarget.blur();
									if (event.key === 'Escape') {
										markers.markerLabelDraft = selectedMarker.label ?? '';
										event.currentTarget.blur();
									}
								}}
							/>
						</label>
						<label class="flex items-center gap-1 text-[var(--video-editor-muted)]">
							{m.video_editor_marker_frame()}
							<Input
								size="xs"
								class="w-20 font-mono"
								type="number"
								aria-label={m.video_editor_marker_frame()}
								min="0"
								step="1"
								value={selectedMarker.frame}
								onchange={(event) => {
									const frame = Number(event.currentTarget.value);
									if (Number.isFinite(frame)) {
										markers.commitMarkerPatch(selectedMarker, {
											frame: Math.max(0, Math.round(frame))
										});
									}
								}}
							/>
							<span class="font-mono text-xs tabular-nums">
								{formatTimelinePreviewTimecode(selectedMarker.frame, timelineStore.fps)}
							</span>
						</label>
						<DropdownMenu.Root>
							<DropdownMenu.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant="ghost"
										size="icon"
										class="size-7 rounded border border-[var(--video-editor-border)]"
										aria-label={m.video_editor_marker_color()}
									>
										<span
											class="size-4 rounded-full border border-[var(--video-editor-border)]"
											style={`background:${selectedMarker.color}`}
										></span>
									</Button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Content class="video-editor-theme w-48 p-2" align="start">
								<div
									class="flex items-center gap-2 px-1 pb-2 text-xs text-[var(--video-editor-muted)]"
								>
									<ColorPicker
										label={m.video_editor_marker_color()}
										value={markers.markerColorForInput(selectedMarker.color)}
										variant="swatch"
										live={false}
										onChange={(value) =>
											markers.commitMarkerPatch(selectedMarker, {
												color: value
											})}
									/>
									{m.video_editor_marker_color()}
								</div>
								<div
									class="grid grid-cols-6 gap-1 border-t border-[var(--video-editor-border)] pt-2"
									role="group"
									aria-label={m.video_editor_marker_color()}
								>
									{#each MARKER_PRESET_COLORS as color, index (color)}
										<button
											type="button"
											class="grid size-6 place-items-center rounded focus-visible:outline-2 focus-visible:outline-[var(--video-editor-accent)] [@media(pointer:coarse)]:size-11"
											aria-label={m.video_editor_marker_color_choice({ number: index + 1 })}
											aria-pressed={selectedMarker.color.toLowerCase() === color.toLowerCase()}
											onclick={() => markers.commitMarkerPatch(selectedMarker, { color })}
										>
											<span
												class="size-4 rounded-full border border-[var(--video-editor-border)] {selectedMarker.color.toLowerCase() ===
												color.toLowerCase()
													? 'ring-2 ring-[var(--video-editor-text)]'
													: ''}"
												style={`background:${color}`}
											></span>
										</button>
									{/each}
								</div>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									class="mt-2 h-7 w-full justify-center text-xs"
									disabled={selectedMarker.color.toLowerCase() === DEFAULT_MARKER_COLOR}
									onclick={() =>
										markers.commitMarkerPatch(selectedMarker, { color: DEFAULT_MARKER_COLOR })}
								>
									{m.video_editor_marker_reset_color()}
								</Button>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
						<Button
							variant="ghost"
							size="icon"
							class="ms-auto size-7 rounded text-red-300 hover:bg-red-500/15 hover:text-red-200"
							aria-label={m.video_editor_delete_marker()}
							onclick={() => markers.deleteTimelineMarker(selectedMarker.id)}
						>
							<ThemeIcon role="delete" class="size-3.5" />
						</Button>
					</div>
				{/if}

				{#if mixerOpen}
					<div
						class="relative min-h-0 shrink-0"
						style:height={`${mixerHeight}px`}
						data-audio-mixer-dock
					>
						<PanelResizeHandle
							edge="top"
							value={mixerHeight}
							minimum={Math.min(160, mixerMaximum)}
							maximum={mixerMaximum}
							defaultValue={Math.min(224, mixerMaximum)}
							label={m.video_editor_mixer()}
							onresize={resizeMixer}
							oncommit={(value) => editorSettings.set('audioMixerHeight', value)}
						/>
						<AudioMixerPanel />
					</div>
				{/if}
			</div>
		{/if}

		<ContextMenu.Root>
			<ContextMenu.Trigger>
				{#snippet child({ props })}
					<div
						{...props}
						bind:this={scrollContainer}
						id="video-editor-timeline-scroll"
						tabindex="-1"
						data-media-placement-surface
						oncontextmenucapture={prepareTimelineContextMenu}
						onkeydown={openTimelineContextMenuFromKeyboard}
						onscroll={scheduleTimelineViewportUpdate}
						onpointerdowncapture={() => {
							editorSession.markUserActivity();
							if (timelineTool.keyboardMoveItemId) finishKeyboardMove(false);
						}}
						onpointerdown={(event) => {
							clearHoverPreview();
							if (mediaPlacement.request) return;
							startMarquee(event);
						}}
						onpointermove={rememberTimelinePointer}
						onpointerleave={forgetTimelinePointer}
						onwheel={onTimelineWheel}
						class="editor-protected-surface timeline-scroll relative min-h-24 flex-1 overflow-auto bg-[var(--timeline-track)] pb-2"
						style:contain="strict"
						data-editor-protected="timeline"
						role="region"
						aria-label={m.video_editor_timeline()}
					>
						{#if mediaPlacement.request || rejectedMove}
							<div
								class="pointer-events-none absolute start-2 end-2 top-1 z-[70] w-auto rounded-md border border-[var(--video-editor-overlay-border)] bg-[var(--video-editor-overlay)] px-3 py-1.5 text-xs text-[var(--video-editor-overlay-text)] shadow-xl sm:end-auto sm:left-1/2 sm:w-max sm:max-w-[calc(100%-1rem)] sm:-translate-x-1/2"
								role="status"
								aria-live="polite"
								data-media-placement-status
							>
								<span class="font-medium">
									{drops.mediaDropPreview?.label ?? mediaPlacement.request?.payload.label ?? ''}
								</span>
								{#if mediaPlacement.request && drops.mediaDropPreview && !rejectedMove}
									<span class="ms-1 tabular-nums">
										{m.video_editor_media_placement_position({
											track: drops.mediaDropPreview.newTrack
												? m.video_editor_source_target_create()
												: (trackBadgeById.get(drops.mediaDropPreview.trackId) ??
													m.video_editor_source_target_create()),
											time: formatTimelinePreviewTimecode(
												drops.mediaDropPreview.from,
												timelineStore.fps
											)
										})}
									</span>
								{/if}
								<span class="ms-1 text-[var(--video-editor-overlay-muted)]">
									{rejectedMove
										? m.video_editor_media_placement_unavailable()
										: !drops.mediaDropPreview
											? m.video_editor_media_placement_instruction()
											: drops.mediaDropPreview.newTrack
												? m.video_editor_media_placement_new_track()
												: drops.mediaDropPreview.valid
													? m.video_editor_media_placement_ready()
													: m.video_editor_media_placement_unavailable()}
								</span>
							</div>
						{/if}
						<div class="relative select-none" style="width:{timelineWidth}px">
							{#if marquee?.active}
								<div
									class="pointer-events-none absolute inset-0 z-50 overflow-hidden"
									style:contain="strict"
								>
									<div
										class="pointer-events-none absolute border border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-accent-soft)]"
										style={marqueeStyle()}
										data-timeline-marquee
									></div>
								</div>
							{/if}
							<!-- Ruler -->
							<div
								class="sticky top-0 z-40 flex h-6 cursor-ew-resize touch-none border-b border-[var(--video-editor-border)] bg-[var(--timeline-track)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)]"
								role="slider"
								tabindex="0"
								aria-label={m.video_editor_playhead()}
								aria-valuemin="0"
								aria-valuemax={timelineStore.maxItemEndFrame}
								aria-valuenow={timelineStore.currentFrame}
								aria-valuetext={formatTimelinePreviewTimecode(
									timelineStore.currentFrame,
									timelineStore.fps
								)}
								aria-disabled={timelineStore.seekLocked}
								onkeydown={onRulerKeydown}
								onpointerdown={startRulerScrub}
							>
								<div
									class="sticky start-0 z-30 h-full shrink-0 border-e border-[var(--video-editor-border)] bg-[var(--timeline-track)]"
									style="width:{TRACK_HEADER_WIDTH}px"
								></div>
								<canvas
									bind:this={rulerCanvas}
									class="pointer-events-none sticky z-10 h-full shrink-0 font-mono"
									style="left:{TRACK_HEADER_WIDTH}px;width:{rulerCanvasWidth}px"
									aria-hidden="true"
								></canvas>
							</div>
							<div
								class="pointer-events-none sticky top-0 z-50 -mt-6 mb-6 h-0 [@media(pointer:coarse)]:z-[51]"
								role="group"
								aria-label={m.video_editor_marker_list()}
							>
								{#each visibleMarkers as marker (marker.id)}
									<button
										type="button"
										class="pointer-events-auto absolute top-0 flex h-6 w-5 -translate-x-1/2 cursor-grab items-start justify-center pt-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-accent-strong)] active:cursor-grabbing [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
										style="left:{timelineX(marker.frame)}px"
										aria-label={`${markers.markerName(marker)}, ${m.video_editor_marker_frame_value({ frame: marker.frame })}`}
										aria-pressed={timelineStore.selectedMarkerId === marker.id}
										data-timeline-marker={marker.id}
										data-marquee-ignore
										onpointerdown={(event) => markers.startMarkerDrag(event, marker)}
										ondblclick={(event) => {
											event.stopPropagation();
											markers.selectMarker(marker);
											requestAnimationFrame(() => {
												document
													.querySelector<HTMLInputElement>('[data-marker-label-input]')
													?.focus();
											});
										}}
										onkeydown={(event) => markers.onMarkerKeydown(event, marker)}
									>
										<span
											class="block h-0 w-0 border-s-[6px] border-e-[6px] border-s-transparent border-e-transparent drop-shadow-sm {timelineStore.selectedMarkerId ===
											marker.id
												? 'drop-shadow-[0_0_2px_var(--video-editor-text)]'
												: ''}"
											style={`border-top:10px solid ${marker.color}`}
										></span>
									</button>
								{/each}
							</div>
							{#if visibleNotes.length}
								<div
									class="pointer-events-none sticky top-0 z-50 -mt-6 mb-6 h-0"
									role="group"
									aria-label={m.compose_ai_context_notes()}
								>
									{#each visibleNotes as entry (entry.note.id)}
										<Tooltip.Root>
											<Tooltip.Trigger>
												{#snippet child({ props: trigger })}
													<button
														{...trigger}
														type="button"
														class="pointer-events-auto absolute top-3 flex h-3 w-3 -translate-x-1/2 cursor-pointer touch-none items-end justify-center focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:top-0 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:items-center"
														style:inset-inline-start={timelineX(entry.place.frame) + 'px'}
														aria-label={entry.note.text}
														aria-pressed={reviewStore.selectedId === entry.note.id}
														data-marquee-ignore
														data-review-tick={entry.note.id}
														onpointerdown={(event) => startRulerScrub(event, entry)}
														onclick={(event) => {
															if (event.detail || timelineStore.seekLocked) return;
															selectNote(entry);
															openNotes?.();
														}}
													>
														<span
															class="h-2 w-1.5 rounded-t-full bg-[var(--video-editor-accent-strong)] ring-1 ring-[var(--video-editor-panel)]"
														></span>
													</button>
												{/snippet}
											</Tooltip.Trigger>
											<Tooltip.Content
												side="top"
												class="max-h-40 max-w-64 overflow-hidden [overflow-wrap:anywhere]"
											>
												<span dir="auto">{entry.note.text}</span>
											</Tooltip.Content>
										</Tooltip.Root>
									{/each}
								</div>
							{/if}
							<TimelineVoiceoverOverlay {timelineX} pixelsPerFrame={pxPerFrame} />

							<!-- Tracks -->
							{#each visibleTrackRows(trackReorder.tracks) as track (track.id)}
								{@const parentTrack = track.parentTrackId
									? timelineStore.tracks.find((candidate) => candidate.id === track.parentTrackId)
									: undefined}
								{@const resolvedTrack = {
									...track,
									...effectiveTrackState(track, timelineStore.tracks)
								}}
								{@const promotedItemId = trackPromotedItemId(track.id)}
								{@const renderPlan = timelineRenderPlan(track.id, promotedItemId)}
								{@const trackTransitions = visibleTransitionsForTrack(track.id, renderPlan)}
								{@const trackDimmed =
									resolvedTrack.visible === false ||
									(track.kind === 'audio' && resolvedTrack.muted)}
								<div
									class="relative isolate border-b border-[var(--video-editor-border)] {trackDimmed
										? 'bg-[var(--video-editor-control)]'
										: ''} {track.isGroup
										? 'z-[31] bg-[var(--video-editor-control-hover)]'
										: ''} {moveGhost?.trackIds.has(track.id) ? 'z-[32]' : ''}"
									style="height:{track.height}px"
									data-track={track.id}
									role="group"
									aria-label={track.name}
									onpointerdown={track.isGroup
										? undefined
										: (event) => drops.placeMediaWithPointer(event, track.id)}
									onpointermove={track.isGroup
										? undefined
										: (event) => drops.hoverMediaPlacement(event, track.id)}
									ondragenter={track.isGroup
										? undefined
										: (event) => drops.previewTrackDrop(event, track.id)}
									ondragover={track.isGroup
										? undefined
										: (event) => drops.previewTrackDrop(event, track.id)}
									ondragleave={track.isGroup ? undefined : drops.leaveTrackDrop}
									ondrop={track.isGroup ? undefined : (event) => drops.dropOnTrack(event, track.id)}
								>
									<div
										class="sticky start-0 z-30 h-full"
										style="width:{TRACK_HEADER_WIDTH}px"
										data-marquee-ignore
									>
										<TimelineTrackHeader
											{track}
											effectiveTrack={resolvedTrack}
											badge={trackBadgeById.get(track.id)}
											targeted={targetedTrackIds.has(track.id)}
											clipCount={trackClipCount(track.id)}
											canDelete={track.isGroup
												? mediaTracks(timelineStore.tracks).length -
														trackChildren(timelineStore.tracks, track.id).length >=
													1
												: mediaTracks(timelineStore.tracks).length > 1}
											selected={track.isGroup
												? trackChildren(timelineStore.tracks, track.id).every((childTrack) =>
														selectedTrackIds.includes(childTrack.id)
													)
												: selectedTrackIds.includes(track.id)}
											child={Boolean(parentTrack)}
											inheritedLocked={Boolean(parentTrack?.locked)}
											inheritedVisible={parentTrack?.visible === false}
											inheritedMuted={Boolean(parentTrack?.muted)}
											inheritedSolo={Boolean(parentTrack?.solo)}
											onselect={(event) => selectTrack(event, track.id)}
											oncollapse={() => editTrack(() => toggleTrackGroupCollapsed(track.id))}
											onungroup={() =>
												editTrack(() => {
													selectedTrackIds = selectedTrackIds.filter(
														(id) =>
															!trackChildren(timelineStore.tracks, track.id).some(
																(child) => child.id === id
															)
													);
													return ungroupTracks(track.id);
												})}
											ondeletegroup={() => requestDeleteGroup(track.id)}
											onmoveup={() => editTrack(() => moveTrack(track.id, -1))}
											onmovedown={() => editTrack(() => moveTrack(track.id, 1))}
											ongroup={() => groupWithSelection(track.id)}
											canGroup={() => canCreateTrackGroup(trackGroupIds(track.id))}
											canCloseGaps={() => canCloseAllGapsOnTrack(track.id)}
											onclosegaps={() => closeTrackGaps(track.id)}
											emptyTrackCount={() =>
												emptyTrackIdsForRemoval(timelineStore.tracks, timelineStore.items, track.id)
													.length}
											ondeleteempty={() => removeEmptyTracksFrom(track.id)}
											onmenuopen={() => selectTrackForMenu(track)}
											onreorderpointerdown={(event) => trackReorder.start(event, track.id)}
										/>
									</div>
									<TimelineTrackDropPreviews
										{drops}
										trackId={track.id}
										{clipStyle}
										{timelineX}
										{frameToPx}
									/>
									{#if renderPlan.isDense}
										<TimelineDensityOverview
											buckets={renderPlan.densityBuckets}
											selectedItemIds={editorSelection.itemIds}
											locked={resolvedTrack.locked}
											scrollLeft={timelineViewport.scrollLeft}
											viewportWidth={timelineViewport.width}
											headerWidth={TRACK_HEADER_WIDTH}
											{pxPerFrame}
											trackHeight={track.height}
											onpointeritem={(event, item) =>
												activeEditTool === 'razor'
													? razorSplitTimelineItem(event, item.id)
													: startDrag(event, item.id, activeEditTool ?? 'move')}
											onselectitem={(event, item) => selectItem(event, item.id)}
										/>
									{/if}
									{#each renderPlan.nativeItems as item (item.id)}
										{@const syncOffsetFrames = linkedSyncOffset(item)}
										{@const trimOverride = trimPreviewOverrides?.get(item.id)}
										<TimelineClip
											{item}
											displayItem={trimOverride ?? item}
											headerWidth={TRACK_HEADER_WIDTH}
											{pxPerFrame}
											trackHeight={track.height}
											{fps}
											selected={activeSelectedItemIdSet.has(item.id)}
											trackLocked={resolvedTrack.locked}
											dimmed={trackDimmed}
											tool={timelineTool.tool}
											rippleTrimEnabled={timelineStore.rippleTrimEnabled}
											pushAvailability={activeEditTool === 'track-push'
												? trackPushAvailability(item)
												: 'ready'}
											pushTitle={activeEditTool === 'track-push' ? trackPushTitle(item) : undefined}
											{syncOffsetFrames}
											ariaLabel={activeEditTool === 'track-push'
												? `${item.label}. ${m.video_editor_track_push_handle()}`
												: timelineItemAriaLabel(item, syncOffsetFrames)}
											keyboardMoving={timelineTool.keyboardMoveItemId === item.id}
											ghost={moveGhost?.offsets.get(item.id)}
											trimPreviewing={trimOverride !== undefined}
											suppressFadeHandles={Boolean(marquee?.active)}
											{tiles}
											{audio}
											{drops}
											trimContext={clipTrimContext}
											onstartdrag={(event, kind, mode) => startDrag(event, item.id, kind, mode)}
											onrazor={(event) => razorSplitTimelineItem(event, item.id)}
											onselect={(event) => selectItem(event, item.id)}
											onopen={() =>
												item.compositionId &&
												void editorCommands.invoke('sequence.open', {
													compositionId: item.compositionId
												})}
											onkeyboardmove={() => handleClipActivate(item)}
											ontrimkey={(event, kind) => applyKeyboardEdit(event, item, kind)}
											onhint={(hint) => (toolbarHint = hint)}
											{onedit}
										/>
									{/each}
									{#each trackTransitions as transition (transition.id)}
										{@const geometry = transitionGeometry(transition, track.id)}
										{#if geometry && !breakingTransitionPreviewIds.includes(transition.id)}
											<!-- svelte-ignore a11y_no_static_element_interactions -->
											<div
												class="group absolute top-1 z-30 flex h-[calc(100%-8px)] items-start justify-center rounded-sm border bg-[repeating-linear-gradient(135deg,var(--video-editor-accent-soft)_0_4px,transparent_4px_8px)] {editorSelection.transitionId ===
												transition.id
													? 'border-[var(--video-editor-accent-strong)] ring-2 ring-[color-mix(in_oklch,var(--video-editor-accent)_48%,transparent)]'
													: 'border-[color-mix(in_oklch,var(--video-editor-accent)_70%,transparent)]'}"
												style="left:{geometry.left}px;width:{geometry.width}px"
												data-transition-id={transition.id}
												ondragenter={(event) =>
													drops.previewTransitionBridgeDrop(event, transition.id)}
												ondragover={(event) =>
													drops.previewTransitionBridgeDrop(event, transition.id)}
												ondragleave={(event) =>
													drops.leaveTransitionBridgeDrop(event, transition.id)}
												ondrop={(event) => drops.dropTransitionOnBridge(event, transition.id)}
											>
												{#if drops.transitionBridgeDropPreviewId === transition.id}
													<div
														class="pointer-events-none absolute inset-0 z-30 rounded-sm border border-dashed border-[var(--video-editor-accent-strong)] bg-[color-mix(in_oklch,var(--video-editor-accent)_28%,transparent)]"
														data-transition-bridge-drop-preview
													></div>
												{/if}
												<button
													type="button"
													class="absolute inset-0 overflow-hidden rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-accent-strong)]"
													aria-label={m.video_editor_transition()}
													onclick={() => selectTransition(transition.id)}
												>
													<span
														class="mt-0.5 inline-block max-w-[calc(100%-8px)] truncate rounded bg-[var(--video-editor-panel)] px-1 text-xs font-medium whitespace-nowrap text-[var(--video-editor-accent-strong)]"
													>
														{localizedTransitionLabel(
															transition.presentation ??
																(transition.type === 'fade-black' ? 'dipToColorDissolve' : 'fade'),
															transition.type === 'fade-black'
																? m.video_editor_transition_dip_black()
																: m.video_editor_transition_cross_dissolve()
														)}
													</span>
												</button>
												<button
													type="button"
													class="absolute inset-y-0 -start-3 z-20 w-6 cursor-ew-resize touch-none rounded-s-sm opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] hover:opacity-100 focus-visible:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] [@media(pointer:coarse)]:-start-[22px] [@media(pointer:coarse)]:w-11"
													aria-label={m.video_editor_transition_resize_start()}
													onkeydown={(event) =>
														resizeTransitionWithKeyboard(event, transition, 'left')}
													onpointerdown={(event) =>
														startTransitionResize(event, transition, 'left')}
												></button>
												<button
													type="button"
													class="absolute inset-y-0 -end-3 z-20 w-6 cursor-ew-resize touch-none rounded-e-sm opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] hover:opacity-100 focus-visible:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] [@media(pointer:coarse)]:-end-[22px] [@media(pointer:coarse)]:w-11"
													aria-label={m.video_editor_transition_resize_end()}
													onkeydown={(event) =>
														resizeTransitionWithKeyboard(event, transition, 'right')}
													onpointerdown={(event) =>
														startTransitionResize(event, transition, 'right')}
												></button>
											</div>
										{/if}
									{/each}
									{#if !track.isGroup}
										<div
											class="absolute inset-x-0 bottom-0 z-50 h-2 cursor-row-resize touch-none bg-transparent focus-visible:bg-[color-mix(in_oklch,var(--video-editor-accent)_25%,transparent)] focus-visible:outline-none [@media(pointer:coarse)]:hidden"
											role="slider"
											tabindex="-1"
											aria-orientation="vertical"
											aria-label={m.video_editor_track_resize({ name: track.name })}
											aria-valuemin={MIN_TRACK_HEIGHT}
											aria-valuemax={MAX_TRACK_HEIGHT}
											aria-valuenow={track.height}
											aria-valuetext={formatTrackHeightText(track.height)}
											data-track-resize={track.id}
											data-marquee-ignore
											onpointerdown={(event) => startTrackHeightResize(event, track.id)}
											ondblclick={(event) => resetTrackHeight(event, track.id)}
											onkeydown={(event) => resizeTrackHeightFromKeyboard(event, track.id)}
										></div>
									{/if}
								</div>
							{/each}

							{#if activeSnapTarget}
								<div
									class="pointer-events-none absolute top-0 bottom-0 z-40 w-px bg-[var(--video-editor-accent-strong)]"
									style="left:{timelineX(activeSnapTarget.frame)}px"
									data-snap-guideline={activeSnapTarget.type}
								>
									<span
										class="absolute start-1 top-6 rounded border border-[var(--video-editor-accent)] bg-[var(--video-editor-panel)] px-1.5 py-0.5 font-mono text-[9px] whitespace-nowrap text-[var(--video-editor-accent-strong)]"
									>
										{m.video_editor_snapped_to({
											time: tickLabel(activeSnapTarget.frame)
										})}
									</span>
								</div>
							{/if}

							{#if $timelinePreviewScrub.frame !== null && timelineX($timelinePreviewScrub.frame) >= timelineViewport.scrollLeft + TRACK_HEADER_WIDTH}
								<div
									class="pointer-events-none absolute top-0 bottom-0 z-40 w-px bg-[color-mix(in_oklch,var(--video-editor-text)_65%,transparent)]"
									style="left:{timelineX($timelinePreviewScrub.frame)}px"
									data-timeline-preview-scrubber
									aria-hidden="true"
								>
									<span
										class="absolute top-1 left-1/2 size-2.5 -translate-x-1/2 rotate-45 rounded-[2px] border border-[var(--video-editor-keyframe-outline)] bg-[var(--video-editor-text)]"
									></span>
									<span
										class="absolute start-1 top-6 rounded border border-[var(--video-editor-overlay-border)] bg-[var(--video-editor-overlay)] px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-[var(--video-editor-overlay-text)] shadow-sm"
										style:transform={`translateX(min(0px, calc(${timelineViewport.scrollLeft + timelineViewport.width - timelineX($timelinePreviewScrub.frame) - 8}px - 100%)))`}
										data-timeline-preview-timecode
									>
										{formatTimelinePreviewTimecode($timelinePreviewScrub.frame, fps)}
									</span>
								</div>
							{/if}

							<!-- Playhead -->
							{#if playheadX >= timelineViewport.scrollLeft + TRACK_HEADER_WIDTH}
								<div
									class="pointer-events-none absolute inset-y-0 start-0 z-30 w-px bg-[var(--video-editor-playhead)] will-change-transform [contain:layout_style]"
									style:transform="translate3d({playheadX}px,0,0)"
								></div>
							{/if}
							<!-- In/out range shade -->
							{#if timelineStore.inPoint !== null && timelineStore.outPoint !== null}
								<div
									class="pointer-events-none absolute top-6 bottom-0 z-10 bg-[var(--video-editor-accent-faint)]"
									style="left:{timelineX(timelineStore.inPoint)}px;width:{frameToPx(
										(timelineStore.outPoint ?? 0) - (timelineStore.inPoint ?? 0)
									)}px"
								></div>
							{/if}
						</div>
					</div>
				{/snippet}
			</ContextMenu.Trigger>
			<!-- Bits UI clicks the item under a released pointer, including the button that opened the menu. -->
			<ContextMenu.Content
				onpointerupcapture={(event: PointerEvent) => {
					if (event.button !== 0) event.preventDefault();
				}}
				side="bottom"
				class="video-editor-theme max-h-(--bits-context-menu-content-available-height) w-60 overflow-y-auto"
			>
				{#if contextTransition}
					<ContextMenu.Item variant="destructive" onclick={removeContextTransition}>
						{m.video_editor_break_transition()}
					</ContextMenu.Item>
				{:else if timelineContextTarget?.kind === 'items'}
					<TimelineItemContextMenu
						itemIds={timelineContextTarget.itemIds}
						primaryId={timelineContextTarget.primaryId}
						canFreeze={canFreezeSelectedItem}
						canJoinSelection={canJoinSelectedItems}
						canLinkSelection={canLinkSelectedItems}
						canUnlinkSelection={canUnlinkSelectedItems}
						bentoAvailable={bentoEligibleIds.length >= 2 ||
							['video', 'image'].includes(
								timelineStore.itemById.get(bentoEligibleIds[0] ?? '')?.type ?? ''
							)}
						{captionConsolidationTarget}
						{clearableKeyframeCount}
						{lockedAnimatedSelectionCount}
						{freezeFramePending}
						{sceneScanPending}
						{transcriptionPendingItemIds}
						onconsolidatecaptions={consolidateSelection}
						onopenbento={() => (bentoLayoutOpen = true)}
						onclearkeyframes={openClearKeyframesDialog}
						onrepeat={() => (repeatOpen = true)}
					/>
				{:else if contextMarker}
					<ContextMenu.Item onclick={() => markers.selectMarker(contextMarker)}>
						{markers.markerName(contextMarker)} ·
						{m.video_editor_marker_frame_value({
							frame: contextMarker.frame
						})}
					</ContextMenu.Item>
					<ContextMenu.Sub>
						<ContextMenu.SubTrigger>{m.video_editor_marker_color()}</ContextMenu.SubTrigger>
						<ContextMenu.SubContent class="video-editor-theme w-44">
							{#each MARKER_PRESET_COLORS as color, index (color)}
								<ContextMenu.Item
									onclick={() => markers.commitMarkerPatch(contextMarker, { color })}
								>
									<span
										class="size-3 rounded-full border border-[var(--video-editor-border)]"
										style={`background:${color}`}
									></span>
									{m.video_editor_marker_color_choice({ number: index + 1 })}
								</ContextMenu.Item>
							{/each}
							<ContextMenu.Separator />
							<ContextMenu.Item
								disabled={contextMarker.color.toLowerCase() === DEFAULT_MARKER_COLOR}
								onclick={() =>
									markers.commitMarkerPatch(contextMarker, { color: DEFAULT_MARKER_COLOR })}
							>
								{m.video_editor_marker_reset_color()}
							</ContextMenu.Item>
						</ContextMenu.SubContent>
					</ContextMenu.Sub>
					<ContextMenu.Separator />
					<ContextMenu.Item
						variant="destructive"
						onclick={() => markers.deleteTimelineMarker(contextMarker.id)}
					>
						{m.video_editor_delete_marker()}
					</ContextMenu.Item>
				{:else if timelineContextTarget?.kind === 'space'}
					{#if contextSpaceGap}
						<ContextMenu.Item disabled={!contextSpaceGapCanClose} onclick={closeContextGap}>
							{m.video_editor_close_gap()}
						</ContextMenu.Item>
						<ContextMenu.Separator />
					{/if}
					<ContextMenu.Item onclick={addContextMarkerFromMenu}>
						{m.video_editor_add_marker()}
						<ContextMenu.Shortcut>
							{formatShortcutBinding(keyboardShortcuts.bindings.ADD_MARKER)}
						</ContextMenu.Shortcut>
					</ContextMenu.Item>
					<ContextMenu.Item disabled={!itemClipboardStore.hasItems} onclick={pasteAtContextSpace}>
						{m.common_paste()}
						<ContextMenu.Shortcut>
							{formatShortcutBinding(keyboardShortcuts.bindings.PASTE)}
						</ContextMenu.Shortcut>
					</ContextMenu.Item>
					<ContextMenu.Item onclick={() => void editorCommands.invoke('clip.addController')}>
						{m.video_editor_motion_add_controller()}
					</ContextMenu.Item>
					<ContextMenu.Separator />
					<ContextMenu.Item
						onclick={() => void editorCommands.invoke('track.add', { kind: 'video' })}
					>
						{m.video_editor_track_add_video()}
					</ContextMenu.Item>
					<ContextMenu.Item
						onclick={() => void editorCommands.invoke('track.add', { kind: 'audio' })}
					>
						{m.video_editor_track_add_audio()}
					</ContextMenu.Item>
				{/if}
			</ContextMenu.Content>
		</ContextMenu.Root>
	</div>
	<TimelineNavigator
		{timelineWidth}
		viewportWidth={timelineViewport.width}
		scrollLeft={timelineViewport.scrollLeft}
		headerWidth={TRACK_HEADER_WIDTH}
		contentFrames={timelineContentFrames}
		zoomLevel={zoom}
		items={navigatorItems}
		onscroll={scrollTimelineFromNavigator}
		onzoom={zoomTimelineFromNavigator}
	/>
	{#if keyframeSheet.open && selectedItem}
		<LazyPanel load={() => import('./timeline-keyframe-sheet.svelte')} rows={3}>
			{#snippet children({ default: TimelineKeyframeSheet })}
				<TimelineKeyframeSheet
					item={selectedItem}
					properties={availableKeyframeProperties}
					headerWidth={TRACK_HEADER_WIDTH}
					{timelineX}
					scrollLeft={timelineViewport.scrollLeft}
					{pxPerFrame}
					viewportWidth={timelineViewport.width}
					maxHeight={Math.max(160, panelHeight - 140)}
					{setCurrentFrame}
					{onedit}
				/>
			{/snippet}
		</LazyPanel>
	{/if}
</div>

<style>
	.timeline-scroll {
		scrollbar-width: none;
	}
	.timeline-scroll::-webkit-scrollbar {
		display: none;
	}
</style>
