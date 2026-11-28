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

	export function applyTimelineVisibilityEntries(
		previous: ReadonlySet<string>,
		entries: Array<{ id: string; isIntersecting: boolean }>
	): Set<string> | null {
		const next = new Set(previous);
		for (const entry of entries) {
			if (entry.isIntersecting) next.add(entry.id);
			else next.delete(entry.id);
		}
		// One observer batch can hold opposing entries for the same target;
		// only the final membership decides whether anything changed.
		if (next.size === previous.size && [...next].every((id) => previous.has(id))) return null;
		return next;
	}

	import { nextKeyboardFrame } from '$lib/video-editor/timeline/keyboard-frame';
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import ColorPicker from '$lib/components/color-picker.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { playhead } from '$lib/video-editor/preview/playhead.svelte';
	import {
		addMarker,
		canCloseAllGapsOnTrack,
		canCloseGapAtPosition,
		closeAllGapsOnTrack,
		closeGapAtPosition,
		setCurrentFrame,
		splitItemsAtFrame,
		joinItems,
		linkItems,
		unlinkItems
	} from '$lib/video-editor/timeline/actions/items';
	import {
		canTrimItemToPlayhead,
		trimItemToPlayhead
	} from '$lib/video-editor/timeline/actions/trim-playhead';
	import { findTrackGapAtFrame } from '$lib/video-editor/timeline/gap-closing';
	import {
		DEFAULT_MARKER_COLOR,
		MARKER_PRESET_COLORS,
		markerAfter,
		markerBefore
	} from '$lib/video-editor/timeline/markers';
	import { shuttleScrubResume } from '$lib/video-editor/preview/shuttle-scrub-resume.svelte';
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
	} from '$lib/video-editor/timeline/zoom';
	import { TIMELINE_WAVEFORM_HEIGHT } from '$lib/video-editor/timeline/waveform-render-window';
	import {
		AUDIO_VOLUME_DB_MAX,
		AUDIO_VOLUME_DB_MIN,
		audioVolumeLinePercent,
		audioVolumeWaveformScale,
		formatAudioVolumeDb
	} from '$lib/video-editor/timeline/audio-volume-line';
	import FilmstripTile from './filmstrip-tile.svelte';
	import MarkerListPopover from './marker-list-popover.svelte';
	import TimelineFadeHandles from './timeline-fade-handles.svelte';
	import { editorSettings } from '$lib/video-editor/settings/editor-settings.svelte';
	import { emitEditorSound } from '$lib/video-editor/sounds/editor-sounds';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { autoKeyframeStore } from '$lib/video-editor/timeline/stores/auto-keyframe-store.svelte';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorCommands } from '$lib/video-editor/commands/registry';
	import { defineEditorCommand } from '$lib/video-editor/commands/types';
	import { shortcutCommandLabels } from '$lib/video-editor/commands/shortcut-labels';
	import { type KeyframeEditorMode } from '$lib/video-editor/timeline/keyframe-shortcuts';
	import { isAnimatedImageMedia } from '$lib/video-editor/media/animated-image-plan';
	import {
		FILMSTRIP_OVERSCAN_PX,
		FILMSTRIP_TILE_WIDTH_PX,
		TimelineMediaTiles
	} from './timeline-media-tiles.svelte';
	import { TimelineMarkerControls } from './timeline-markers.svelte';
	import { TimelineAudioVolume } from './timeline-audio-volume.svelte';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { keyframeFramesForItem } from '$lib/video-editor/timeline/actions/keyframe-cuts';
	import TimelineKeyframeTicks from './timeline-keyframe-ticks.svelte';
	import { createTimelineAudioSkimController } from '$lib/video-editor/audio/audio-skim-controller.svelte';
	import { previewPlaybackSettings } from '$lib/video-editor/preview/playback-settings.svelte';
	import {
		formatTimelinePreviewTimecode,
		timelinePreviewScrub
	} from '$lib/video-editor/preview/timeline-preview-scrub';
	import {
		MAX_TRACK_HEIGHT,
		MIN_TRACK_HEIGHT,
		clampTrackHeight,
		formatTrackHeightText,
		nextTrackHeightKeyboard,
		resetTrackHeightsInList,
		resizeAllTracksInList,
		resizeTrackInList
	} from '$lib/video-editor/timeline/track-resize';
	import { Slider } from '$lib/components/ui/slider';
	import { Input } from '$lib/components/ui/input';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import AppSelect from '$lib/components/app-select.svelte';
	import { keyframeClearOptions } from '$lib/video-editor/timeline/actions/keyframes';
	import type { KeyframeClearProperty } from '$lib/video-editor/timeline/actions/keyframes';
	import type {
		KeyframeProperty,
		TimelineItem,
		TimelineMarker,
		TimelineTransition
	} from '$lib/video-editor/project/types';
	import { getAnimatablePropertiesForItem } from '$lib/video-editor/timeline/animated-properties';
	import { editorPropertyLabel } from '$lib/video-editor/timeline/keyframe-editor';
	import { pathVertexSelectionStore } from '$lib/video-editor/timeline/stores/path-vertex-selection-store.svelte';
	import { visiblePathVertexProperties } from '$lib/video-editor/timeline/path-vertex-visibility';
	import { effectPropertyLabel } from '$lib/video-editor/effects/effect-keyframes';
	import { canJoinMultipleItems } from '$lib/video-editor/timeline/join-items';
	import {
		isRateStretchableType,
		planCanvasNudge,
		planLinkedMoveGesture,
		planLinkedSlipGesture,
		planRateStretchGesture,
		planRippleTrimGesture,
		planRollingTrimGesture,
		planSlideGesture,
		planTrimGesture
	} from '$lib/video-editor/timeline/edit-gesture';
	import {
		buildBaselineMap,
		editPreviewStore
	} from '$lib/video-editor/preview/edit-preview-store.svelte';
	import {
		buildSnapTargets,
		calculateAdaptiveSnapThreshold,
		calculateMoveSnap,
		timelineNavigationSnapPoints,
		type SnapTarget
	} from '$lib/video-editor/timeline/snapping';
	import {
		createTrackPushGesturePlan,
		resolveTrackPush,
		trackPushGapBefore,
		trackPushGapsByItemId,
		type TrackPushGesturePlan
	} from '$lib/video-editor/timeline/track-push';
	import {
		DENSE_TIMELINE_TRACK_ITEM_THRESHOLD,
		buildTimelineDensityBuckets,
		buildTimelineItemRangeIndex,
		buildTimelineTrackRenderPlan,
		queryTimelineItemRange,
		timelineCullRange,
		type TimelineItemRangeIndex,
		type TimelineTrackRenderPlan
	} from '$lib/video-editor/timeline/timeline-viewport';
	import {
		captureSnapshot,
		restoreSnapshot,
		snapshotsEqual
	} from '$lib/video-editor/timeline/commands/snapshot.svelte';
	import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { itemClipboardStore } from '$lib/video-editor/timeline/stores/item-clipboard-store.svelte';
	import type { TimelineSnapshot } from '$lib/video-editor/timeline/commands/types';
	import {
		pruneInvalidTransitions,
		pruneOrphanedTransitions,
		removeTransition,
		transitionsStore,
		updateTransition
	} from '$lib/video-editor/timeline/actions/transitions.svelte';
	import {
		buildInsertedGapPreviewUpdatesForSyncLockedTracks,
		buildRemovedIntervalPreviewUpdatesForSyncLockedTracks,
		propagateInsertedGapToSyncLockedTracks,
		propagateRemovedIntervalsToSyncLockedTracks,
		type SyncLockPreviewUpdate
	} from '$lib/video-editor/timeline/actions/sync-lock-ripple';
	import {
		getMaxTransitionDuration,
		resolveTransitionWindow
	} from '$lib/video-editor/timeline/transition-planner';
	import { localizedTransitionLabel } from '$lib/video-editor/transitions/labels';
	import {
		addTrack,
		createTrackGroup,
		canCreateTrackGroup,
		moveTrack,
		renameTrack,
		removeTrackGroupWithContents,
		removeEmptyTracks,
		removeTrack,
		toggleTrackLock,
		toggleTrackMute,
		toggleTrackSolo,
		toggleTrackSyncLock,
		toggleTrackVisibility,
		toggleTrackGroupCollapsed,
		ungroupTracks,
		type TrackKind
	} from '$lib/video-editor/timeline/actions/tracks';
	import { emptyTrackIdsForRemoval } from '$lib/video-editor/timeline/track-removal';
	import {
		effectiveMediaTracks,
		effectiveTrackState,
		isTrackEffectivelyLocked,
		isTrackGroup,
		mediaTracks,
		trackChildren,
		visibleTrackRows
	} from '$lib/video-editor/timeline/utils/track-groups';
	import TimelineTrackHeader from './timeline-track-header.svelte';
	import { createTrackReorder } from './timeline-track-reorder.svelte';
	import { createTimelineDropTargets } from './timeline-drop-targets.svelte';
	import TimelineTrackDropPreviews from './timeline-track-drop-previews.svelte';
	import TimelineItemContextMenu from './timeline-item-context-menu.svelte';
	import TimelineDensityOverview from './timeline-density-overview.svelte';
	import TimelineNavigator from './timeline-navigator.svelte';
	import AudioMixerPanel from './audio-mixer-panel.svelte';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import DestructiveConfirmDialog from '$lib/components/destructive-confirm-dialog.svelte';
	import BentoLayoutDialog from './bento-layout-dialog.svelte';
	import ClearKeyframesDialog from './clear-keyframes-dialog.svelte';
	import { eligibleBentoItemIds } from '$lib/video-editor/timeline/actions/bento-layout';
	import TimelineVoiceoverOverlay from './timeline-voiceover-overlay.svelte';
	import {
		canLinkSelection,
		expandSelectionWithLinkedItems,
		getLinkedSyncOffsetsById,
		getSynchronizedLinkedItems,
		getSynchronizedLinkedSelection
	} from '$lib/video-editor/timeline/utils/linked-items';
	import TimelineLinkedSyncBadge from './timeline-linked-sync-badge.svelte';
	import { detachAudio } from '../timeline/actions/detach-audio';
	import { formatLinkedSyncOffset } from '$lib/video-editor/timeline/linked-sync-display';
	import { updateTimelineItemSelection } from '$lib/video-editor/timeline/selection';
	import { clearEffectDragData } from '$lib/video-editor/timeline/effect-drop';
	import {
		consolidateCaptionItems,
		type CaptionConsolidationOptions
	} from '$lib/video-editor/timeline/actions/captions';
	import { clearActiveMediaDrag } from '$lib/video-editor/media/media-drag';
	import { mediaPlacement } from '$lib/video-editor/media/media-placement.svelte';
	import { Button } from '$lib/components/ui/button';
	import * as ContextMenu from '$lib/components/ui/context-menu';
	import { ThemeIcon, ProtectedIcon } from '$lib/themes/icons';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { showToast } from '$lib/toast';
	let {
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
		importProjectAsset,
		selectedItemId = $bindable(null),
		selectedItemIds = $bindable([]),
		selectedTransitionId = $bindable(null)
	}: {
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
		selectedItemId?: string | null;
		selectedItemIds?: string[];
		selectedTransitionId?: string | null;
	} = $props();
	let scrollContainer = $state<HTMLDivElement | null>(null);
	const trackReorder = createTrackReorder(
		() => scrollContainer,
		() => onedit()
	);
	let timelineViewport = $state({ scrollLeft: 0, width: 0 });
	let timelineViewportAnimationFrame: number | null = null;
	let visibleTimelineItemIds = $state.raw<Set<string>>(new Set());
	let hiddenTimelineItemIds: string[] = [];

	/** Batch clip unmounts (zoom out, scroll) into one visibility update. */
	function forgetVisibleTimelineItem(itemId: string): void {
		if (hiddenTimelineItemIds.length === 0) {
			queueMicrotask(() => {
				const ids = hiddenTimelineItemIds;
				hiddenTimelineItemIds = [];
				if (!ids.some((id) => visibleTimelineItemIds.has(id))) return;
				const next = new Set(visibleTimelineItemIds);
				for (const id of ids) next.delete(id);
				visibleTimelineItemIds = next;
			});
		}
		hiddenTimelineItemIds.push(itemId);
	}
	let timelineItemObserver: IntersectionObserver | null = null;
	let selectedTrackIds = $state.raw<string[]>([]);
	const replacesGroupNames = $derived(
		timelineStore.tracks.some((track) => {
			if (!track.isGroup) return false;
			const children = trackChildren(timelineStore.tracks, track.id);
			return children.length > 0 && children.every((child) => selectedTrackIds.includes(child.id));
		})
	);
	type TimelineContextTarget =
		| { kind: 'items'; itemIds: string[]; primaryId: string }
		| { kind: 'transition'; transitionId: string }
		| { kind: 'marker'; markerId: string }
		| { kind: 'track'; trackId: string }
		| { kind: 'space'; frame: number; trackId: string | null };
	let timelineContextTarget = $state<TimelineContextTarget | null>(null);
	let deleteGroupTarget = $state<{
		id: string;
		name: string;
		trackCount: number;
	} | null>(null);
	let deleteGroupDialogOpen = $state(false);
	let bentoLayoutOpen = $state(false);
	let clearKeyframesDialogOpen = $state(false);
	let mixerOpen = $state(false);
	let mixerHeight = $state(editorSettings.audioMixerHeight);
	let keyframesOpen = $state(false);
	let keyframesPanel = $state<{
		addKeyframeAtPlayhead: (property: KeyframeProperty) => void;
		fitActiveKeyframeView: () => void;
		setPendingKeyframeProperty: (value: string) => void;
		setKeyframeEditorMode: (value: string) => void;
	}>();
	let lastTimelinePointerScreenX: number | null = null;
	let queuedTimelineZoom: { level: number; scrollLeft: number } | null = null;
	let timelineZoomAnimationFrame: number | null = null;
	let hoverPreviewAnimationFrame: number | null = null;
	let pendingHoverPreviewClientX: number | null = null;
	const TRACK_HEADER_WIDTH = 180;
	const audioSkimController = createTimelineAudioSkimController();
	const tiles = new TimelineMediaTiles({
		viewport: () => timelineViewport,
		pxPerFrame: () => pxPerFrame,
		fps: () => fps,
		visibleItemIds: () => visibleTimelineItemIds,
		frameToPx: (frame: number) => frameToPx(frame),
		headerWidth: TRACK_HEADER_WIDTH
	});
	const markers = new TimelineMarkerControls({
		onClearSelection: () => {
			selectedItemId = null;
			selectedItemIds = [];
			selectedTransitionId = null;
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
		if (!selectedItemId) {
			selectedItemIds = [];
			return;
		}
		if (!selectedItemIds.includes(selectedItemId)) selectedItemIds = [selectedItemId];
	});

	$effect(() => {
		const itemIds = timelineStore.itemById;
		tiles.pruneWaveformRenderCache(itemIds);
		const existingIds = selectedItemIds.filter((id) => itemIds.has(id));
		if (existingIds.length !== selectedItemIds.length) selectedItemIds = existingIds;
		if (selectedItemId && !itemIds.has(selectedItemId)) {
			selectedItemId = existingIds.at(-1) ?? null;
		}
	});

	$effect(() => {
		if (
			selectedTransitionId &&
			!transitionsStore.list.some((transition) => transition.id === selectedTransitionId)
		) {
			selectedTransitionId = null;
		}
	});

	$effect(() => tiles.syncWaveformDemand());

	type TimelineDragKind =
		| 'move'
		| 'track-push'
		| 'trim-start'
		| 'trim-end'
		| 'slip'
		| 'slide'
		| 'rate-stretch'
		| 'rate-stretch-start'
		| 'rate-stretch-end';
	type AdvancedEditTool = 'razor' | 'slip' | 'slide' | 'rate-stretch' | 'track-push';
	let activeEditTool = $state<AdvancedEditTool | null>(null);
	let hoveredTimelineItemId = $state<string | null>(null);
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
	let syncLockPreviewById = $state.raw<Record<string, SyncLockPreviewUpdate>>({});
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
		startX: number;
		startY: number;
		currentX: number;
		currentY: number;
		active: boolean;
		additive: boolean;
		baseIds: string[];
		basePrimary: string | null;
		baseTransition: string | null;
	} | null>(null);
	let rejectedMove = $state(false);
	const drops = createTimelineDropTargets({
		scrollContainer: () => scrollContainer,
		headerWidth: TRACK_HEADER_WIDTH,
		pxToFrame: (px) => pxToFrame(px),
		zoom: () => zoom,
		pxPerFrame: () => pxPerFrame,
		snapTargets: () => snapTargetsFor([]),
		setActiveSnapTarget: (target) => (activeSnapTarget = target),
		selectedItemIds: () => selectedItemIds,
		selectItems: (ids) => {
			selectedItemId = ids[0] ?? null;
			selectedItemIds = ids;
		},
		selectTransition: (id) => {
			selectedTransitionId = id;
			selectedItemId = null;
			selectedItemIds = [];
		},
		projectId: () => projectId,
		importProjectAsset: () => importProjectAsset,
		onedit: () => onedit()
	});

	// Reactive filmstrip state per video mediaId; frames stream in from the
	// extraction worker and tiles render as they arrive.

	function updateTimelineViewport(): void {
		timelineViewportAnimationFrame = null;
		if (!scrollContainer) return;
		const { scrollLeft, clientWidth } = scrollContainer;
		if (!hasTimelineViewportChanged(timelineViewport, scrollLeft, clientWidth)) return;
		timelineViewport = { scrollLeft, width: clientWidth };
		timelineStore._setScrollPosition(scrollLeft);
	}

	$effect(() => {
		const position = timelineStore.scrollPosition;
		if (scrollContainer && Math.abs(scrollContainer.scrollLeft - position) > 1) {
			scrollContainer.scrollLeft = position;
			scheduleTimelineViewportUpdate();
		}
	});

	function scheduleTimelineViewportUpdate(): void {
		if (timelineViewportAnimationFrame !== null) return;
		timelineViewportAnimationFrame = requestAnimationFrame(updateTimelineViewport);
	}

	function observeTimelineItem(node: HTMLElement, itemId: string) {
		queueMicrotask(() => {
			if (!node.isConnected || !scrollContainer) return;
			if (!timelineItemObserver) {
				timelineItemObserver = new IntersectionObserver(
					(entries) => {
						const updates: Array<{ id: string; isIntersecting: boolean }> = [];
						for (const entry of entries) {
							const id =
								entry.target instanceof HTMLElement
									? entry.target.dataset.timelineItemId
									: undefined;
							if (!id) continue;
							updates.push({ id, isIntersecting: entry.isIntersecting });
						}
						const next = applyTimelineVisibilityEntries(visibleTimelineItemIds, updates);
						if (next) visibleTimelineItemIds = next;
					},
					{
						root: scrollContainer,
						rootMargin: `0px ${FILMSTRIP_OVERSCAN_PX}px`
					}
				);
			}
			timelineItemObserver.observe(node);
		});
		return {
			destroy: () => {
				timelineItemObserver?.unobserve(node);
				forgetVisibleTimelineItem(itemId);
			}
		};
	}

	// Reactive animated-image (GIF/WebP) state per mediaId; frames stream in
	// from the extraction worker and tiles render as they arrive.

	$effect(() => {
		tiles.syncAnimatedImages();
	});

	$effect(() => {
		tiles.syncFilmstrips();
	});

	const fps = $derived(editorSession.fps);
	const zoom = $derived(timelineStore.zoomLevel);
	const pxPerFrame = $derived(timelinePixelsPerFrame(zoom));
	const playheadX = $derived(timelineX(playhead.frame));
	const selectedItemIdSet = $derived(new Set(selectedItemIds));
	const sortedMarkers = $derived(
		timelineStore.markers.toSorted((left, right) => left.frame - right.frame)
	);
	const cutListFormats = $derived([
		['csv-timecode', m.video_editor_cut_list_format_csv_timecode()],
		['csv-seconds', m.video_editor_cut_list_format_csv_seconds()],
		['tsv-timecode', m.video_editor_cut_list_format_tsv()],
		['chapters', m.video_editor_cut_list_format_chapters()],
		['srt', m.video_editor_cut_list_format_srt()]
	] as const);
	/** Keyframe ticks need about 40 px per second before they read as marks, not texture. */
	const showKeyframeTicks = $derived(editorSession.snapCutsToKeyframes && pxPerFrame * fps >= 40);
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
	function freezeTimelineIndexes(promotedItemIds: string[]): void {
		frozenTimelineItemRangeIndexes = timelineItemRangeIndexes;
		frozenTimelineDensityBucketsByTrackId = timelineDensityBucketsByTrackId;
		dragPromotedItemIds = [...new Set(promotedItemIds)];
		timelineIndexesFrozen = true;
	}
	function releaseTimelineIndexes(): void {
		timelineIndexesFrozen = false;
		frozenTimelineItemRangeIndexes = null;
		frozenTimelineDensityBucketsByTrackId = null;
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

	function timelineRenderPlan(trackId: string): TimelineTrackRenderPlan {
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
			selectedItemIds: [...selectedItemIds, ...dragPromotedItemIds],
			primarySelectedItemId: selectedItemId,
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
			if (transition.id === selectedTransitionId) return true;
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

	function rulerTicks(): number[] {
		// Aim for one label every ~80px.
		const framesPerTickOptions = [1, 5, 10, 30, 60, 150, 300, 600, 1800, 3600];
		const target = Math.ceil(80 / pxPerFrame);
		const step = framesPerTickOptions.find((option) => option >= target) ?? 3600;
		const ticks: number[] = [];
		for (let f = 0; f <= (timelineWidth - TRACK_HEADER_WIDTH) / pxPerFrame; f += step)
			ticks.push(f);
		return ticks;
	}

	function tickLabel(frame: number): string {
		const total = frame / fps;
		return `${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, '0')}`;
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

	function previewedItem(item: TimelineItem): TimelineItem {
		const preview = syncLockPreviewById[item.id];
		if (!preview) return item;
		return {
			...item,
			from: preview.from ?? item.from,
			durationInFrames: preview.durationInFrames ?? item.durationInFrames
		};
	}

	const linkedSyncOffsetsById = $derived(getLinkedSyncOffsetsById(timelineStore.items, fps));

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
		parts.push(m.video_editor_timing_keyboard());
		return parts.join('. ');
	}

	function setSyncLockPreview(updates: SyncLockPreviewUpdate[]): void {
		syncLockPreviewById = Object.fromEntries(updates.map((update) => [update.id, update]));
	}

	function clearSyncLockPreview(): void {
		syncLockPreviewById = {};
	}

	function transitionGeometry(
		transition: TimelineTransition,
		trackId: string
	): { left: number; width: number } | null {
		const outgoingItem = timelineStore.itemById.get(transition.fromItemId);
		const incomingItem = timelineStore.itemById.get(transition.toItemId);
		if (
			!outgoingItem ||
			!incomingItem ||
			syncLockPreviewById[outgoingItem.id]?.hidden ||
			syncLockPreviewById[incomingItem.id]?.hidden ||
			outgoingItem.trackId !== trackId ||
			incomingItem.trackId !== trackId
		)
			return null;
		const outgoing = previewedItem(outgoingItem);
		const incoming = previewedItem(incomingItem);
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
		selectedTransitionId = id;
		selectedItemId = null;
		selectedItemIds = [];
	}

	function removeContextTransition(): void {
		if (!contextTransition) return;
		removeTransition(contextTransition.id);
		selectedTransitionId = null;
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

	function moveTransitionResize(event: PointerEvent): void {
		if (!transitionResize || event.pointerId !== transitionResize.pointerId) return;
		transitionResize.currentDuration = transitionDurationFromPointer(event.clientX);
	}

	function finishTransitionResize(cancelled = false): void {
		if (!transitionResize) return;
		const resize = transitionResize;
		transitionResize = null;
		window.removeEventListener('pointermove', moveTransitionResize);
		window.removeEventListener('pointerup', releaseTransitionResize);
		window.removeEventListener('pointercancel', cancelTransitionResize);
		window.removeEventListener('keydown', cancelTransitionResizeOnEscape);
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

	function cancelTransitionResize(): void {
		finishTransitionResize(true);
	}

	function cancelTransitionResizeOnEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.preventDefault();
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
		const maxDuration = getMaxTransitionDuration(
			outgoing,
			incoming,
			transition.alignment ?? 0.5,
			timelineStore.fps
		);
		transitionResize = {
			id: transition.id,
			handle,
			pointerId: event.pointerId,
			startX: event.clientX,
			initialDuration: transition.durationInFrames,
			currentDuration: transition.durationInFrames,
			maxDuration
		};
		window.addEventListener('pointermove', moveTransitionResize);
		window.addEventListener('pointerup', releaseTransitionResize);
		window.addEventListener('pointercancel', cancelTransitionResize);
		window.addEventListener('keydown', cancelTransitionResizeOnEscape);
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
		const maxDuration = getMaxTransitionDuration(
			outgoing,
			incoming,
			current.alignment ?? 0.5,
			timelineStore.fps
		);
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
			if (!selectedItemIds.includes(itemId)) {
				const selection = updateTimelineItemSelection(
					timelineStore.items,
					selectedItemIds,
					itemId,
					timelineStore.linkedSelectionEnabled,
					false
				);
				selectedItemIds = selection.ids;
			}
			selectedItemId = itemId;
			selectedTransitionId = null;
			timelineStore._setSelectedMarkerId(null);
			timelineContextTarget = {
				kind: 'items',
				itemIds: selectedItemIds.filter((id) => timelineStore.itemById.has(id)),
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

		const headerTrackId = element?.closest<HTMLElement>('[data-track-header]')?.dataset.trackHeader;
		if (headerTrackId) {
			const track = timelineStore.tracks.find((candidate) => candidate.id === headerTrackId);
			if (!track) return;
			const ids = isTrackGroup(track)
				? trackChildren(timelineStore.tracks, track.id).map((childTrack) => childTrack.id)
				: [track.id];
			if (!ids.every((id) => selectedTrackIds.includes(id))) selectedTrackIds = ids;
			timelineContextTarget = { kind: 'track', trackId: headerTrackId };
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
		selectedItemId = null;
		selectedItemIds = [];
		selectedTransitionId = null;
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

	function moveRulerScrub(event: PointerEvent): void {
		if (!rulerScrub || rulerScrub.pointerId !== event.pointerId) return;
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
		seekAndSkim(event.clientX);
		rulerScrub = null;
		window.removeEventListener('pointermove', moveRulerScrub);
		window.removeEventListener('pointerup', finishRulerScrub);
		window.removeEventListener('pointercancel', cancelRulerScrub);
		scheduleAudioSkimStop();
		shuttleScrubResume.commit();
	}

	function cancelRulerScrub(event?: PointerEvent): void {
		if (event && rulerScrub && rulerScrub.pointerId !== event.pointerId) return;
		const animationFrame = rulerScrub?.animationFrame;
		if (animationFrame !== null && animationFrame !== undefined) {
			cancelAnimationFrame(animationFrame);
		}
		rulerScrub = null;
		window.removeEventListener('pointermove', moveRulerScrub);
		window.removeEventListener('pointerup', finishRulerScrub);
		window.removeEventListener('pointercancel', cancelRulerScrub);
		audioSkimController.stop();
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
	}

	function startRulerScrub(event: PointerEvent): void {
		if (event.button !== 0 || rulerScrub || timelineStore.seekLocked) return;
		clearHoverPreview();
		event.preventDefault();
		event.stopPropagation();
		shuttleScrubResume.begin();
		if (audioSkimStopTimer) clearTimeout(audioSkimStopTimer);
		audioSkimStopTimer = null;
		rulerScrub = {
			pointerId: event.pointerId,
			latestClientX: event.clientX,
			animationFrame: null
		};
		seekAndSkim(event.clientX);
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

	function moveTrackHeightResize(event: PointerEvent): void {
		if (!trackHeightResize || event.pointerId !== trackHeightResize.pointerId) return;
		event.preventDefault();
		applyTrackHeightResize(event.clientY);
	}

	function cleanupTrackHeightResize(): void {
		if (!trackHeightResize) return;
		document.body.style.cursor = trackHeightResize.bodyCursor;
		document.body.style.userSelect = trackHeightResize.bodyUserSelect;
		window.removeEventListener('pointermove', moveTrackHeightResize);
		window.removeEventListener('pointerup', finishTrackHeightResize);
		window.removeEventListener('pointercancel', cancelTrackHeightResize);
		window.removeEventListener('keydown', onTrackHeightResizeKeydown);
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

	function onTrackHeightResizeKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.preventDefault();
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
		window.addEventListener('pointermove', moveTrackHeightResize);
		window.addEventListener('pointerup', finishTrackHeightResize);
		window.addEventListener('pointercancel', cancelTrackHeightResize);
		window.addEventListener('keydown', onTrackHeightResizeKeydown);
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

	function jumpToMarker(marker: TimelineMarker | undefined): void {
		if (!marker) return;
		markers.selectMarker(marker);
	}

	function marqueeStyle(): string {
		if (!marquee || !scrollContainer) return '';
		const rect = scrollContainer.getBoundingClientRect();
		const left =
			Math.min(marquee.startX, marquee.currentX) - rect.left + scrollContainer.scrollLeft;
		const top = Math.min(marquee.startY, marquee.currentY) - rect.top + scrollContainer.scrollTop;
		return `left:${left}px;top:${top}px;width:${Math.abs(marquee.currentX - marquee.startX)}px;height:${Math.abs(marquee.currentY - marquee.startY)}px`;
	}

	function updateMarqueeSelection(): void {
		if (!marquee?.active || !scrollContainer) return;
		selectedTransitionId = null;
		const selectionRect = {
			left: Math.min(marquee.startX, marquee.currentX),
			right: Math.max(marquee.startX, marquee.currentX),
			top: Math.min(marquee.startY, marquee.currentY),
			bottom: Math.max(marquee.startY, marquee.currentY)
		};
		const containerRect = scrollContainer.getBoundingClientRect();
		const contentLeft =
			selectionRect.left - containerRect.left + scrollContainer.scrollLeft - TRACK_HEADER_WIDTH;
		const contentRight =
			selectionRect.right - containerRect.left + scrollContainer.scrollLeft - TRACK_HEADER_WIDTH;
		const frameRange = {
			start: Math.max(0, contentLeft / pxPerFrame),
			end: Math.max(0, contentRight / pxPerFrame)
		};
		const hitIds: string[] = [];
		if (frameRange.end > frameRange.start) {
			for (const trackElement of scrollContainer.querySelectorAll<HTMLElement>('[data-track]')) {
				const trackRect = trackElement.getBoundingClientRect();
				if (trackRect.top >= selectionRect.bottom || trackRect.bottom <= selectionRect.top)
					continue;
				const trackId = trackElement.dataset.track;
				const index = trackId ? timelineItemRangeIndexes.get(trackId) : undefined;
				if (!index || !trackId || isTrackEffectivelyLocked(trackId, timelineStore.tracks)) continue;
				for (const item of queryTimelineItemRange(index, frameRange)) hitIds.push(item.id);
			}
		}
		selectedItemIds = marquee.additive
			? Array.from(new Set([...marquee.baseIds, ...hitIds]))
			: hitIds;
		selectedItemId = hitIds.at(-1) ?? selectedItemIds.at(-1) ?? null;
	}

	function onMarqueePointerMove(event: PointerEvent): void {
		if (!marquee) return;
		marquee.currentX = event.clientX;
		marquee.currentY = event.clientY;
		if (
			!marquee.active &&
			Math.hypot(event.clientX - marquee.startX, event.clientY - marquee.startY) >=
				DRAG_THRESHOLD_PIXELS
		) {
			marquee.active = true;
		}
		updateMarqueeSelection();
	}

	function finishMarquee(): void {
		if (!marquee) return;
		if (!marquee.active && !marquee.additive) {
			selectedItemIds = [];
			selectedItemId = null;
			selectedTransitionId = null;
		}
		marquee = null;
		window.removeEventListener('pointermove', onMarqueePointerMove);
		window.removeEventListener('pointerup', finishMarquee);
		window.removeEventListener('pointercancel', cancelMarquee);
		window.removeEventListener('keydown', onMarqueeKeydown, true);
	}

	function cancelMarquee(): void {
		if (!marquee) return;
		const previous = marquee;
		finishMarquee();
		selectedItemIds = previous.baseIds;
		selectedItemId = previous.basePrimary;
		selectedTransitionId = previous.baseTransition;
	}
	function onMarqueeKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		event.stopImmediatePropagation();
		cancelMarquee();
	}
	function startMarquee(event: PointerEvent): void {
		if (event.button !== 0 || drag || marquee) return;
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		if (target.closest('button, input, select, textarea, [role=slider], [data-marquee-ignore]'))
			return;
		if (
			!scrollContainer ||
			event.clientX < scrollContainer.getBoundingClientRect().left + TRACK_HEADER_WIDTH
		)
			return;
		clearHoverPreview();
		event.preventDefault();
		const additive = event.metaKey || event.ctrlKey || event.shiftKey;
		marquee = {
			startX: event.clientX,
			startY: event.clientY,
			currentX: event.clientX,
			currentY: event.clientY,
			active: false,
			additive,
			baseIds: [...selectedItemIds],
			basePrimary: selectedItemId,
			baseTransition: selectedTransitionId
		};
		window.addEventListener('pointermove', onMarqueePointerMove);
		window.addEventListener('pointerup', finishMarquee);
		window.addEventListener('pointercancel', cancelMarquee);
		window.addEventListener('keydown', onMarqueeKeydown, true);
	}

	function trackForItem(item: TimelineItem) {
		return effectiveMediaTracks(timelineStore.tracks).find((track) => track.id === item.trackId);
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
		return [
			...targets,
			...ids.flatMap((id) => {
				const item = timelineStore.itemById.get(id);
				return item?.mediaId
					? keyframeFramesForItem(item, mediaPool.get(item.mediaId), fps).map((frame) => ({
							frame,
							type: 'keyframe' as const,
							itemId: id
						}))
					: [];
			})
		];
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
		const previousPrimaryId = selectedItemId;
		selectedTransitionId = null;
		const selection = updateTimelineItemSelection(
			timelineStore.items,
			selectedItemIds,
			id,
			timelineStore.linkedSelectionEnabled,
			mode === 'toggle'
		);
		selectedItemIds = selection.ids;
		selectedItemId = selection.primaryId;
		if (selectedItemId !== previousPrimaryId) {
			emitEditorSound('select', editorSession.clock.isPlaying);
		}
	}

	function splitTimelineItemAtFrame(itemId: string, frame: number): boolean {
		const targetIds = timelineStore.linkedSelectionEnabled
			? expandSelectionWithLinkedItems(timelineStore.items, [itemId])
			: [itemId];
		const result = splitItemsAtFrame(frame, targetIds);
		if (result.left.length === 0) return false;
		selectedItemIds = result.left;
		selectedItemId = result.left.includes(itemId) ? itemId : (result.left.at(-1) ?? null);
		selectedTransitionId = null;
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

	function handleTimelineItemKeydown(
		event: KeyboardEvent,
		item: TimelineItem,
		tool: AdvancedEditTool | null
	): void {
		if (tool === 'razor') {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			splitTimelineItemAtFrame(item.id, timelineStore.currentFrame);
			return;
		}
		applyKeyboardEdit(event, item, tool ?? 'move');
	}

	function linkSelection(): void {
		if (!linkItems(selectedItemIds)) return;
		selectedItemIds = expandSelectionWithLinkedItems(timelineStore.items, selectedItemIds);
		selectedItemId = selectedItemIds.at(-1) ?? null;
		onedit();
	}

	function unlinkSelection(): void {
		if (!unlinkItems(selectedItemIds)) return;
		onedit();
	}
	function detachItemAudio(itemId: string): void {
		const audioId = detachAudio(itemId);
		if (!audioId) return;
		selectedItemIds = expandSelectionWithLinkedItems(timelineStore.items, [audioId]);
		selectedItemId = audioId;
		onedit();
	}

	function joinSelectionItems(itemIds: string[]): void {
		const joinedIds = joinItems(itemIds);
		if (joinedIds.length === 0) return;
		selectedItemIds = joinedIds;
		selectedItemId = joinedIds.at(-1) ?? null;
		onedit();
	}

	function joinSelection(): void {
		joinSelectionItems(selectedItemIds);
	}

	function consolidateSelection(): void {
		if (!captionConsolidationTarget) return;
		const result = consolidateCaptionItems(captionConsolidationTarget);
		if (result.itemIds.length === 0) return;
		selectedItemIds = result.itemIds;
		selectedItemId = result.itemIds.at(-1) ?? null;
		onedit();
	}

	function panelCommand(
		id: string,
		shortcuts: EditorShortcutId[],
		run: (shortcut: EditorShortcutId) => void
	) {
		return defineEditorCommand({
			id: `timeline.${id}`,
			label: shortcutCommandLabels[shortcuts[0]!],
			scope: 'timeline',
			shortcuts,
			repeat: true,
			run: (ctx) => {
				if (ctx.shortcut) run(ctx.shortcut);
				return { ok: true };
			}
		});
	}

	function toolCommand(tool: AdvancedEditTool, shortcut: EditorShortcutId) {
		return panelCommand(`tool.${tool}`, [shortcut], () => toggleEditTool(tool));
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
			selectedItemIds = timelineStore.items
				.filter(
					(item) =>
						!item.sequenceColorGrade &&
						!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
				)
				.map((item) => item.id);
			selectedItemId = selectedItemIds.at(-1) ?? null;
			selectedTransitionId = null;
		}),
		panelCommand('zoomIn', ['ZOOM_IN'], () => zoomBy(TIMELINE_ZOOM_STEP)),
		panelCommand('zoomOut', ['ZOOM_OUT'], () => zoomBy(1 / TIMELINE_ZOOM_STEP)),
		panelCommand('zoomTo100', ['ZOOM_TO_100', 'ZOOM_TO_100_ALT'], () => zoomTo100()),
		panelCommand('zoomToFit', ['ZOOM_TO_FIT'], () => zoomToFit()),
		panelCommand('link', ['LINK_AUDIO_VIDEO'], () => linkSelection()),
		panelCommand('unlink', ['UNLINK_AUDIO_VIDEO'], () => unlinkSelection()),
		panelCommand('join', ['JOIN_ITEMS'], () => joinSelection()),
		panelCommand('clearKeyframes', ['CLEAR_KEYFRAMES'], () => openClearKeyframesDialog()),
		panelCommand('splitAtCursor', ['SPLIT_AT_CURSOR'], () => splitHoveredTimelineItem()),
		toolCommand('razor', 'RAZOR_TOOL'),
		toolCommand('rate-stretch', 'RATE_STRETCH_TOOL'),
		toolCommand('slip', 'SLIP_TOOL'),
		toolCommand('slide', 'SLIDE_TOOL'),
		panelCommand('tool.selection', ['SELECTION_TOOL'], () => {
			activeEditTool = null;
			editPreviewStore.clear();
		}),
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

	function startDrag(event: PointerEvent, id: string, requestedKind: TimelineDragKind): void {
		if (event.button !== 0) return;
		shuttleScrubResume.cancel();
		clearHoverPreview();
		clearSyncLockPreview();
		breakingTransitionPreviewIds = [];
		event.stopPropagation();
		if (event.currentTarget instanceof HTMLElement) {
			event.currentTarget.focus({ preventScroll: true });
		}
		const modifiesSelection =
			requestedKind === 'move' && (event.metaKey || event.ctrlKey || event.shiftKey);
		const collapseSelectionOnClick =
			requestedKind === 'move' &&
			!modifiesSelection &&
			!event.altKey &&
			selectedItemIds.includes(id);
		if (modifiesSelection || !selectedItemIds.includes(id))
			applyItemSelection(id, modifiesSelection ? 'toggle' : 'replace');
		else selectedItemId = id;
		// Removing a clip from the selection must not start moving it.
		if (!selectedItemIds.includes(id)) return;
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
		const rollingNeighbor =
			(kind === 'trim-start' || kind === 'trim-end') && event.altKey && !event.shiftKey
				? findRollingNeighbor(item, kind)
				: null;
		if ((kind === 'trim-start' || kind === 'trim-end') && event.altKey && !rollingNeighbor) return;
		const ripple = (kind === 'trim-start' || kind === 'trim-end') && event.shiftKey;
		let breakingTransitionIds =
			(kind === 'trim-start' || kind === 'trim-end') && !event.shiftKey && !event.altKey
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
		const moveSelectionIds = selectedItemIds.includes(id) ? selectedItemIds : [id];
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
		drag = {
			kind,
			id,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			original: $state.snapshot(item),
			beforeSnapshot,
			editItems,
			selectedItemIds: [...moveSelectionIds],
			snapTargets: snapTargetsFor(excludedIds),
			rollingNeighbor: rollingNeighbor ? $state.snapshot(rollingNeighbor) : null,
			ripple,
			rippleMoveIds: [],
			breakingTransitionIds,
			baseExcludedIds: [...excludedIds],
			baseBreakingTransitionIds: [...breakingTransitionIds],
			altHeld: event.altKey,
			stretchHandle: rateStretchHandle(kind),
			slideLeft: slideNeighbors?.left ? $state.snapshot(slideNeighbors.left) : null,
			slideRight: slideNeighbors?.right ? $state.snapshot(slideNeighbors.right) : null,
			trackPushPlan,
			trackPushDelta: 0,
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
		window.addEventListener('keydown', onDragKeyDown);
		window.addEventListener('keyup', onDragKeyUp);
	}

	function snapThreshold(): number {
		return calculateAdaptiveSnapThreshold(zoom, pxPerFrame);
	}

	function onPointerMove(event: PointerEvent): void {
		if (!drag || event.pointerId !== drag.pointerId) return;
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
			const targetTrackId =
				document.elementFromPoint(clientX, drag.latestClientY)?.closest<HTMLElement>('[data-track]')
					?.dataset.track ?? drag.original.trackId;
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
			previewMoveItems(moves);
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
			if (updates.length > 0) {
				const dragId = drag.id;
				const anchorPatch = updates.find((candidate) => candidate.id === dragId)?.patch;
				const hasSourceChange =
					anchorPatch?.sourceStart !== undefined &&
					anchorPatch.sourceStart !== (drag.original.sourceStart ?? 0);
				if (hasSourceChange) {
					previewUpdateItems(updates);
					ensureEditPreviewPublished();
				}
			}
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
			}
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
			previewUpdateItems([
				{ id: drag.id, patch: plan.patch },
				...(plan.linkedPatches ?? []),
				...plan.moves.map((move) => ({
					id: move.id,
					patch: { from: move.from }
				}))
			]);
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
				const durationInFrames = plan.patch.durationInFrames ?? drag.original.durationInFrames;
				const shift = durationInFrames - drag.original.durationInFrames;
				const editedTrackIds = new Set(
					getSynchronizedLinkedItems(drag.editItems, drag.original.id).map(
						(candidate) => candidate.trackId
					)
				);
				const oldEnd = drag.original.from + drag.original.durationInFrames;
				setSyncLockPreview(
					shift < 0
						? buildRemovedIntervalPreviewUpdatesForSyncLockedTracks({
								items: drag.beforeSnapshot.items,
								tracks: drag.beforeSnapshot.tracks,
								editedTrackIds,
								intervals: [{ start: oldEnd + shift, end: oldEnd }]
							})
						: shift > 0
							? buildInsertedGapPreviewUpdatesForSyncLockedTracks({
									items: drag.beforeSnapshot.items,
									tracks: drag.beforeSnapshot.tracks,
									editedTrackIds,
									cutFrame: oldEnd,
									amount: shift
								})
							: []
				);
				ensureEditPreviewPublished();
			}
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
		previewUpdateItems([{ id: drag.id, patch: plan.patch }, ...(plan.linkedPatches ?? [])]);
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
		if (cancelled) {
			restoreSnapshot(completed.beforeSnapshot);
		} else if (completed.activated) {
			timelineStore._commitPreviewItems();
		}
		if (!cancelled && completed.ripple) {
			const current = timelineStore.itemById.get(completed.id);
			const shift = current ? current.durationInFrames - completed.original.durationInFrames : 0;
			if (shift !== 0) {
				const editedTrackIds = new Set(
					getSynchronizedLinkedItems(completed.editItems, completed.original.id).map(
						(candidate) => candidate.trackId
					)
				);
				const oldEnd = completed.original.from + completed.original.durationInFrames;
				if (shift < 0) {
					propagateRemovedIntervalsToSyncLockedTracks({
						editedTrackIds,
						intervals: [{ start: oldEnd + shift, end: oldEnd }]
					});
				} else {
					propagateInsertedGapToSyncLockedTracks({
						editedTrackIds,
						cutFrame: oldEnd,
						amount: shift
					});
				}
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
		clearSyncLockPreview();
		breakingTransitionPreviewIds = [];
		editPreviewStore.clear();
		// A click that never crossed the drag threshold applied no edit.
		if (
			!cancelled &&
			completed.activated &&
			!snapshotsEqual(completed.beforeSnapshot, captureSnapshot())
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
		if (drag && event.pointerId === drag.pointerId) finishDrag(true);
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
		if (enabled) setRollingMode(false);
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
			clearSyncLockPreview();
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
			drag.rollingNeighbor = $state.snapshot(neighbor);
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
		if (event.key === 'Shift') setRippleMode(false);
		if (event.key === 'Alt') {
			if (drag) drag.altHeld = false;
			setRollingMode(false);
		}
	}

	/**
	 * Canvas-pixel nudge for Shift+Arrow / Mod+Shift+Arrow, ported from FreeCut's
	 * Shift+Arrow visual-nudge hotkeys (1 px, 10 px with Mod). COLLISION
	 * RESOLUTION with the timeline frame nudge below: Shift+Arrow moves selected
	 * *visual* items on the canvas and never touches timeline frames; timeline-only
	 * kinds (audio/adjustment/controller) keep the frame path (Shift = x10). Plain
	 * arrows without Shift always stay on the frame path. This matches the
	 * NUDGE_* shortcut labels ("Nudge selection ... by N px").
	 * Returns true when a canvas nudge was committed.
	 */
	function nudgeSelectionOnCanvas(event: KeyboardEvent, item: TimelineItem): boolean {
		if (drag || !event.shiftKey) return false;
		const unit =
			event.key === 'ArrowLeft'
				? [-1, 0]
				: event.key === 'ArrowRight'
					? [1, 0]
					: event.key === 'ArrowUp'
						? [0, -1]
						: event.key === 'ArrowDown'
							? [0, 1]
							: null;
		if (!unit) return false;
		const step = event.metaKey || event.ctrlKey ? 10 : 1;
		const updates = planCanvasNudge(
			timelineStore.items,
			selectedItemIds,
			item.id,
			unit[0] * step,
			unit[1] * step
		).filter(
			(update) =>
				!isTrackEffectivelyLocked(
					timelineStore.itemById.get(update.id)?.trackId ?? '',
					timelineStore.tracks
				)
		);
		if (updates.length === 0) return false;
		event.preventDefault();
		event.stopPropagation();
		const before = captureSnapshot();
		timelineStore._updateItems(updates);
		if (!snapshotsEqual(before, captureSnapshot())) {
			commandHistory.addUndoEntry({ type: 'NUDGE_ITEMS' }, before);
			onedit();
		}
		return true;
	}

	function applyKeyboardEdit(
		event: KeyboardEvent,
		item: TimelineItem,
		kind: TimelineDragKind
	): void {
		if (nudgeSelectionOnCanvas(event, item)) return;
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
					selectedItemIds.includes(item.id) ? selectedItemIds : [item.id]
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
			const plan = planRateStretchGesture(
				item,
				rateStretchHandle(kind),
				delta,
				editItems,
				fps,
				[],
				1,
				before.transitions
			);
			if (plan) {
				timelineStore._updateItems([
					{ id: item.id, patch: plan.patch },
					...(plan.linkedPatches ?? []),
					...plan.moves.map((move) => ({
						id: move.id,
						patch: { from: move.from }
					}))
				]);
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

	function addNamedTrack(kind: TrackKind): void {
		const number =
			mediaTracks(timelineStore.tracks).filter((track) => track.kind === kind).length + 1;
		addTrack(
			kind,
			kind === 'video'
				? m.video_editor_track_video_name({ number })
				: m.video_editor_track_audio_name({ number })
		);
		onedit();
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

	function createGroupFromSelection(): void {
		const validIds = selectedTrackIds.filter((id) =>
			mediaTracks(timelineStore.tracks).some((track) => track.id === id)
		);
		if (validIds.length === 0) return;
		const number = timelineStore.tracks.filter(isTrackGroup).length + 1;
		if (!createTrackGroup(validIds, m.video_editor_track_group_name({ number }))) return;
		selectedTrackIds = [];
		onedit();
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

	function toggleEditTool(tool: AdvancedEditTool): void {
		activeEditTool = activeEditTool === tool ? null : tool;
		editPreviewStore.clear();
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

	function ensureEditPreviewPublished(): void {
		if (editPreviewStore.current) bumpEditPreview();
		else beginEditPreview();
	}

	function toggleSnap(): void {
		const enabled = !timelineStore.snapEnabled;
		timelineStore._setSnapEnabled(enabled);
		emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
	}

	function toggleAudioSkimming(): void {
		previewPlaybackSettings.toggleAudioSkimming();
		if (!previewPlaybackSettings.audioSkimmingEnabled) audioSkimController.stop();
		emitEditorSound(
			previewPlaybackSettings.audioSkimmingEnabled ? 'toggleOn' : 'toggleOff',
			editorSession.clock.isPlaying
		);
	}

	function toggleLinkedSelection(): void {
		const enabled = !timelineStore.linkedSelectionEnabled;
		timelineStore._setLinkedSelectionEnabled(enabled);
		emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
	}

	function editTrack(action: () => boolean, sound?: 'toggleOn' | 'toggleOff'): void {
		if (!action()) return;
		onedit();
		if (sound) emitEditorSound(sound, editorSession.clock.isPlaying);
	}

	function closeContextGap(): void {
		if (timelineContextTarget?.kind !== 'space' || !timelineContextTarget.trackId) return;
		if (closeGapAtPosition(timelineContextTarget.trackId, timelineContextTarget.frame)) onedit();
	}

	function closeContextTrackGaps(): void {
		if (!contextTrack || contextTrack.isGroup) return;
		if (closeAllGapsOnTrack(contextTrack.id)) onedit();
	}

	function removeContextEmptyTracks(): void {
		if (!contextTrack || contextTrack.isGroup) return;
		const removedIds = new Set(removeEmptyTracks(contextTrack.id));
		if (removedIds.size === 0) return;
		selectedTrackIds = selectedTrackIds.filter((trackId) => !removedIds.has(trackId));
		onedit();
	}

	function deleteTrack(trackId: string): void {
		const removedItemIds = new Set(
			timelineStore.items.filter((item) => item.trackId === trackId).map((item) => item.id)
		);
		const selectedWasRemoved = selectedItemId ? removedItemIds.has(selectedItemId) : false;
		if (!removeTrack(trackId)) return;
		if (selectedWasRemoved) selectedItemId = null;
		selectedItemIds = selectedItemIds.filter((id) => !removedItemIds.has(id));
		selectedTrackIds = selectedTrackIds.filter((id) => id !== trackId);
		onedit();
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
		if (marquee) finishMarquee();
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
		timelineItemObserver?.disconnect();
		timelineItemObserver = null;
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
		cancelQueuedTimelineZoom();
		const nextLevel = clampTimelineZoom(level);
		const nextScrollLeft = anchoredTimelineScrollLeft({
			anchor,
			nextZoomLevel: nextLevel,
			headerWidth: TRACK_HEADER_WIDTH
		});
		timelineStore._setZoomLevel(nextLevel);
		queueMicrotask(() => {
			if (scrollContainer) scrollContainer.scrollLeft = nextScrollLeft;
		});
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
		// Bits UI normalizes an externally supplied value to the nearest step and
		// reports it through onValueChange. Ignore that sub-step echo so buttons,
		// wheel input, and restored project zoom remain exact.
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
		lastTimelinePointerScreenX = event.clientX - scrollContainer.getBoundingClientRect().left;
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
		timelineStore._setZoomLevel(queued.level);
		queueMicrotask(() => {
			if (scrollContainer) scrollContainer.scrollLeft = queued.scrollLeft;
		});
	}

	function onTimelineWheel(event: WheelEvent): void {
		if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0 || !scrollContainer) return;
		event.preventDefault();
		clearHoverPreview();
		const pointerScreenX = event.clientX - scrollContainer.getBoundingClientRect().left;
		lastTimelinePointerScreenX = pointerScreenX;
		const baseLevel = queuedTimelineZoom?.level ?? zoom;
		const baseScrollLeft = queuedTimelineZoom?.scrollLeft ?? scrollContainer.scrollLeft;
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

	let pendingKeyframeProperty = $state<KeyframeProperty>('opacity');
	let keyframeEditorMode = $state<KeyframeEditorMode>('dopesheet');
	let selectedKeyframe = $state<{
		property: KeyframeProperty;
		frame: number;
	} | null>(null);

	const selectedItem = $derived(
		selectedItemId ? timelineStore.itemById.get(selectedItemId) : undefined
	);
	const clearKeyframeDialogOptions = $derived.by(() => {
		const grouped = new Map<
			KeyframeClearProperty,
			{ value: KeyframeClearProperty; label: string; keyframeCount: number }
		>();
		for (const itemId of selectedItemIds) {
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
		selectedItemIds.filter((itemId) => {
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
	const canLinkSelectedItems = $derived(canLinkSelection(timelineStore.items, selectedItemIds));
	const canUnlinkSelectedItems = $derived(
		selectedItemIds.some((id) => timelineStore.itemById.get(id)?.linkedGroupId !== undefined)
	);
	const contextTrack = $derived.by(() => {
		const target = timelineContextTarget;
		return target?.kind === 'track'
			? timelineStore.tracks.find((track) => track.id === target.trackId)
			: undefined;
	});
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
	const contextTrackGapsCanClose = $derived(
		contextTrack !== undefined && !contextTrack.isGroup && canCloseAllGapsOnTrack(contextTrack.id)
	);
	const contextEmptyTrackIds = $derived.by(() =>
		contextTrack && !contextTrack.isGroup
			? emptyTrackIdsForRemoval(timelineStore.tracks, timelineStore.items, contextTrack.id)
			: []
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
		const lockedTrackIds = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const groups = new Map<string, TimelineItem[]>();
		for (const id of selectedItemIds) {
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
		const lockedTrackIds = new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		);
		const selected = selectedItemIds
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
		if (!selectedItem || selectedItem.type !== 'video') return false;
		if (isTrackEffectivelyLocked(selectedItem.trackId, timelineStore.tracks)) return false;
		const frame = timelineStore.currentFrame;
		return (
			frame > selectedItem.from &&
			frame < selectedItem.from + selectedItem.durationInFrames &&
			!transitionsStore.at(selectedItem, frame - selectedItem.from)
		);
	});
	const bentoEligibleIds = $derived(eligibleBentoItemIds(selectedItemIds));
	const pathVertexSelection = $derived(
		selectedItem ? pathVertexSelectionStore.forItem(selectedItem.id) : null
	);
	const availableKeyframeProperties = $derived(
		selectedItem
			? visiblePathVertexProperties(getAnimatablePropertiesForItem(selectedItem), {
					itemKeyframes: selectedItem.keyframes,
					selectedVertexIndices: pathVertexSelection?.indices,
					showAllVertices: pathVertexSelection?.showAll,
					alwaysInclude: selectedKeyframe?.property
				})
			: []
	);
	$effect(() => {
		if (availableKeyframeProperties.includes(pendingKeyframeProperty)) return;
		const property = availableKeyframeProperties.includes('opacity')
			? 'opacity'
			: availableKeyframeProperties[0];
		if (property) pendingKeyframeProperty = property;
	});
	const hasPendingKeyframeProperty = $derived(
		availableKeyframeProperties.includes(pendingKeyframeProperty)
	);
	const keyframePropertyOptions = $derived(
		availableKeyframeProperties.map((property) => ({
			value: property,
			label: keyframeLabel(property)
		}))
	);
	const keyframeViewOptions = $derived([
		{ value: 'dopesheet', label: m.video_editor_keyframe_view_dopesheet() },
		{ value: 'graph', label: m.video_editor_keyframe_view_graph() },
		{ value: 'split', label: m.video_editor_keyframe_view_split() }
	]);

	onMount(() =>
		editorCommands.register([placementCommand], {
			surface: {
				scope: 'timeline',
				isActive: () => mediaPlacement.request !== null && drops.mediaDropPreview !== null
			}
		})
	);
	onMount(() => editorCommands.register(panelCommands));

	onMount(() => {
		if (!scrollContainer) return;
		scrollContainer.scrollLeft = timelineStore.scrollPosition;
		updateTimelineViewport();
		const observer = new ResizeObserver(scheduleTimelineViewportUpdate);
		observer.observe(scrollContainer);
		return () => observer.disconnect();
	});

	function keyframeLabel(property: KeyframeProperty): string {
		return (
			(selectedItem && effectPropertyLabel(selectedItem, property)) ??
			(selectedItem ? editorPropertyLabel(selectedItem, property) : property)
		);
	}

	function clearKeyframePropertyLabel(item: TimelineItem, property: KeyframeClearProperty): string {
		if (property === 'position') return m.video_editor_expression_position();
		if (property === 'scale') return m.video_editor_expression_scale();
		if (property === 'anchor') return m.video_editor_expression_anchor();
		const label = effectPropertyLabel(item, property) ?? editorPropertyLabel(item, property);
		return `${label.slice(0, 1).toLocaleUpperCase()}${label.slice(1)}`;
	}

	function openClearKeyframesDialog(): void {
		if (clearableKeyframeCount === 0) return;
		clearKeyframesDialogOpen = true;
	}

	const canTrimSelectedStart = $derived(
		selectedItem ? canTrimItemToPlayhead(selectedItem.id, 'start') : false
	);
	const canTrimSelectedEnd = $derived(
		selectedItem ? canTrimItemToPlayhead(selectedItem.id, 'end') : false
	);

	function trimSelectedToPlayhead(edge: 'start' | 'end'): void {
		if (!selectedItem) return;
		if (trimItemToPlayhead(selectedItem.id, edge)) onedit();
	}
</script>

<div class="flex size-full min-h-0 flex-col">
	<div
		class="flex max-w-full min-w-0 shrink-0 scroll-px-1 items-center gap-2 overflow-x-auto px-3 py-1"
		onfocusin={(event) => {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			requestAnimationFrame(() => {
				if (target.isConnected && document.activeElement === target)
					target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			});
		}}
	>
		<div class="flex items-center gap-0.5 ps-0.5">
			<Button
				variant="ghost"
				size="icon"
				class="size-7 rounded"
				aria-label={m.video_editor_add_marker()}
				title={`${m.video_editor_add_marker()} (M)`}
				onclick={() => markers.addMarkerAtPlayhead()}
			>
				<ProtectedIcon icon="editor-marker" class="size-3.5" />
			</Button>
			<MarkerListPopover {onedit} onselect={(marker) => markers.selectMarker(marker)} />
			<Button
				variant="ghost"
				size="icon"
				class="size-7 rounded data-[active=true]:bg-navigation-active data-[active=true]:text-navigation-active-foreground"
				data-active={timelineStore.snapEnabled}
				aria-pressed={timelineStore.snapEnabled}
				aria-label={timelineStore.snapEnabled
					? m.video_editor_snap_disable()
					: m.video_editor_snap_enable()}
				title={timelineStore.snapEnabled
					? m.video_editor_snap_disable()
					: m.video_editor_snap_enable()}
				onclick={toggleSnap}
			>
				<ProtectedIcon icon="editor-snap" class="size-3.5" />
			</Button>
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon"
							class="size-7 rounded"
							aria-label={`${m.video_editor_timeline()}: ${m.image_editor_more_actions()}`}
							title={`${m.video_editor_timeline()}: ${m.image_editor_more_actions()}`}
						>
							<ThemeIcon role="more-horizontal" class="size-3.5" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content
					class="video-editor-theme max-h-(--bits-dropdown-menu-content-available-height) w-60 overflow-y-auto"
					collisionPadding={8}
					align="start"
				>
					<DropdownMenu.Item onclick={() => addNamedTrack('video')}>
						{m.video_editor_track_add_video()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => addNamedTrack('audio')}>
						{m.video_editor_track_add_audio()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						disabled={!markerBefore(timelineStore.markers, timelineStore.currentFrame)}
						onclick={() =>
							jumpToMarker(markerBefore(timelineStore.markers, timelineStore.currentFrame))}
					>
						{m.video_editor_previous_marker()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={!markerAfter(timelineStore.markers, timelineStore.currentFrame)}
						onclick={() =>
							jumpToMarker(markerAfter(timelineStore.markers, timelineStore.currentFrame))}
					>
						{m.video_editor_next_marker()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						disabled={!canCreateTrackGroup(selectedTrackIds)}
						class="max-w-[calc(100vw-2rem)] whitespace-normal"
						onclick={createGroupFromSelection}
					>
						{replacesGroupNames
							? m.video_editor_track_group_merge()
							: m.video_editor_track_group_selected()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.CheckboxItem
						checked={previewPlaybackSettings.audioSkimmingEnabled}
						onCheckedChange={toggleAudioSkimming}
					>
						{m.video_editor_audio_skimming_hint()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem
						checked={timelineStore.linkedSelectionEnabled}
						onCheckedChange={toggleLinkedSelection}
					>
						{m.video_editor_linked_selection_enable()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem
						checked={editorSession.snapCutsToKeyframes}
						onCheckedChange={() => void editorCommands.invoke('snapping.toggleKeyframeCuts')}
					>
						{m.video_editor_snap_cuts_command()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						disabled={timelineStore.inPoint === null || timelineStore.outPoint === null}
						onclick={() => void editorCommands.invoke('range.extract')}
					>
						{m.video_editor_shortcuts_command_extract()}
						<DropdownMenu.Shortcut
							>{formatShortcutBinding(
								keyboardShortcuts.bindings.EXTRACT_IN_OUT
							)}</DropdownMenu.Shortcut
						>
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => void editorCommands.invoke('cutList.import')}>
						{m.video_editor_cut_list_import()}
					</DropdownMenu.Item>
					<DropdownMenu.Sub>
						<DropdownMenu.SubTrigger disabled={timelineStore.items.length === 0}>
							{m.video_editor_cut_list_export()}
						</DropdownMenu.SubTrigger>
						<DropdownMenu.SubContent class="video-editor-theme w-52">
							{#each cutListFormats as [format, label] (format)}
								<DropdownMenu.Item
									onclick={() => void editorCommands.invoke('cutList.export', { format })}
								>
									{label}
								</DropdownMenu.Item>
							{/each}
						</DropdownMenu.SubContent>
					</DropdownMenu.Sub>
					<DropdownMenu.Separator />
					{#each [['razor', m.video_editor_shortcuts_command_razor_tool()], ['slip', m.video_editor_slip()], ['slide', m.video_editor_slide()], ['rate-stretch', m.video_editor_rate_stretch()], ['track-push', m.video_editor_track_push()]] as tool}
						<DropdownMenu.CheckboxItem
							checked={activeEditTool === tool[0]}
							onCheckedChange={() => toggleEditTool(tool[0] as AdvancedEditTool)}
						>
							{tool[1]}
						</DropdownMenu.CheckboxItem>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>
		<div class="ms-auto flex items-center gap-1">
			{#if selectedItem}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="icon"
								class="size-7 rounded"
								aria-label={`${selectedItem.label}: ${m.image_editor_more_actions()}`}
								title={`${selectedItem.label}: ${m.image_editor_more_actions()}`}
							>
								<ThemeIcon role="more-horizontal" class="size-3.5" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content class="video-editor-theme w-60" align="end">
						<DropdownMenu.Item
							disabled={!canTrimSelectedStart}
							onSelect={() => trimSelectedToPlayhead('start')}
						>
							{m.video_editor_trim_start_playhead()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={!canTrimSelectedEnd}
							onSelect={() => trimSelectedToPlayhead('end')}
						>
							{m.video_editor_trim_end_playhead()}
						</DropdownMenu.Item>
						<DropdownMenu.Separator />
						<DropdownMenu.Item
							disabled={bentoEligibleIds.length < 2}
							onclick={() => (bentoLayoutOpen = true)}
						>
							{m.video_editor_bento_open()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							disabled={!canFreezeSelectedItem || freezeFramePending}
							onclick={() =>
								void editorCommands.invoke('clip.freezeFrame', { itemId: selectedItem.id })}
						>
							{m.video_editor_freeze_frame()}
						</DropdownMenu.Item>
						<DropdownMenu.Item disabled={!canJoinSelectedItems} onclick={joinSelection}>
							{m.video_editor_join_selected()}
						</DropdownMenu.Item>
						{#if captionConsolidationTarget}
							<DropdownMenu.Item onclick={consolidateSelection}>
								{m.video_editor_consolidate_captions()}
							</DropdownMenu.Item>
						{/if}
						<DropdownMenu.Separator />
						<DropdownMenu.Item disabled={!canLinkSelectedItems} onclick={linkSelection}>
							{m.video_editor_link_selected()}
						</DropdownMenu.Item>
						<DropdownMenu.Item disabled={!canUnlinkSelectedItems} onclick={unlinkSelection}>
							{m.video_editor_unlink_selected()}
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<Button
					variant="ghost"
					size="icon"
					class="size-7 rounded data-[active=true]:bg-[var(--video-editor-selection)] data-[active=true]:text-[var(--video-editor-selection-text)]"
					data-active={keyframesOpen}
					aria-pressed={keyframesOpen}
					aria-label={m.video_editor_keyframes()}
					title={m.video_editor_keyframes()}
					onclick={() => (keyframesOpen = !keyframesOpen)}
				>
					<ProtectedIcon icon="editor-keyframe" class="size-3.5" />
				</Button>
				{#if keyframesOpen}
					<AppSelect
						class="h-7 w-36 text-xs"
						value={pendingKeyframeProperty}
						disabled={!hasPendingKeyframeProperty}
						options={keyframePropertyOptions}
						ariaLabel={m.video_editor_keyframe_property()}
						onValueChange={(value) => keyframesPanel?.setPendingKeyframeProperty(value)}
					/>
					<button
						type="button"
						class="flex items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
						disabled={!hasPendingKeyframeProperty}
						onclick={() => keyframesPanel?.addKeyframeAtPlayhead(pendingKeyframeProperty)}
						><ProtectedIcon icon="editor-keyframe" class="size-2.5 fill-current" />
						{m.video_editor_keyframe_add()}</button
					>
					<button
						type="button"
						class="rounded px-1.5 py-0.5 text-xs font-semibold text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] disabled:cursor-not-allowed disabled:opacity-40 data-[active=true]:bg-[var(--video-editor-primary)] data-[active=true]:text-[var(--video-editor-primary-text)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
						data-active={selectedItem
							? autoKeyframeStore.isEnabled(selectedItem.id, pendingKeyframeProperty)
							: false}
						aria-pressed={selectedItem
							? autoKeyframeStore.isEnabled(selectedItem.id, pendingKeyframeProperty)
							: false}
						disabled={!hasPendingKeyframeProperty}
						aria-label={m.video_editor_property_auto_key({
							property: keyframeLabel(pendingKeyframeProperty)
						})}
						onclick={() =>
							selectedItem && autoKeyframeStore.toggle(selectedItem.id, pendingKeyframeProperty)}
						>A</button
					>
					<button
						type="button"
						class="rounded px-1 py-0.5 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
						disabled={clearableKeyframeCount === 0}
						aria-label={m.video_editor_clear_keyframes_toolbar()}
						title={m.video_editor_clear_keyframes_toolbar_hint()}
						onclick={openClearKeyframesDialog}
					>
						{m.video_editor_clear_keyframes_toolbar()}
					</button>
					<AppSelect
						class="h-7 w-24 text-xs"
						value={keyframeEditorMode}
						options={keyframeViewOptions}
						ariaLabel={m.video_editor_keyframe_view()}
						onValueChange={(value) => keyframesPanel?.setKeyframeEditorMode(value)}
					/>
				{/if}
			{/if}
			<Button
				variant="ghost"
				size="icon"
				class="size-7 rounded data-[active=true]:bg-[var(--video-editor-selection)] data-[active=true]:text-[var(--video-editor-selection-text)]"
				data-active={mixerOpen}
				aria-pressed={mixerOpen}
				aria-label={m.video_editor_mixer_toggle()}
				title={m.video_editor_mixer_toggle_hint()}
				onclick={toggleMixer}
			>
				<ThemeIcon role="controls" class="size-3.5" />
			</Button>
			<button
				type="button"
				class="rounded p-1 hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				aria-label={m.video_editor_zoom_out()}
				title={m.video_editor_zoom_out_hint()}
				onclick={() => zoomBy(1 / TIMELINE_ZOOM_STEP)}
			>
				<ProtectedIcon icon="editor-zoom-out" class="size-4" />
			</button>
			<Slider
				class="w-28"
				min={0}
				max={1}
				step={0.001}
				value={timelineZoomToSlider(zoom)}
				ariaLabel={m.video_editor_zoom()}
				onValueChange={changeTimelineZoomFromSlider}
			/>
			<button
				type="button"
				class="rounded p-1 hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				aria-label={m.video_editor_zoom_in()}
				title={m.video_editor_zoom_in_hint()}
				onclick={() => zoomBy(TIMELINE_ZOOM_STEP)}
			>
				<ProtectedIcon icon="editor-zoom-in" class="size-4" />
			</button>
			<button
				type="button"
				class="min-w-10 rounded px-1 py-0.5 font-mono text-xs text-[var(--video-editor-muted)] tabular-nums hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				aria-label={m.video_editor_zoom_100()}
				title={m.video_editor_zoom_100_hint()}
				onclick={zoomTo100}
			>
				{Math.round(zoom * 100)}%
			</button>
			<button
				type="button"
				class="rounded p-1 hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				aria-label={m.video_editor_zoom_fit()}
				title={m.video_editor_zoom_fit_hint()}
				onclick={zoomToFit}
			>
				<ProtectedIcon icon="editor-zoom-fit" class="size-4" />
			</button>
		</div>
	</div>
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
			selectedItemIds = selectedItemIds.filter((id) => {
				const item = timelineStore.itemById.get(id);
				return item ? !removedTrackIds.has(item.trackId) : false;
			});
			if (selectedItemId && !timelineStore.itemById.has(selectedItemId)) selectedItemId = null;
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

	<ClearKeyframesDialog
		bind:open={clearKeyframesDialogOpen}
		itemIds={selectedItemIds}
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
						<span class="shrink-0 font-medium text-[var(--video-editor-text)]"
							>{markers.markerName(selectedMarker)}</span
						>
						<label class="flex items-center gap-1 text-[var(--video-editor-muted)]">
							{m.video_editor_marker_label()}
							<Input
								class="h-7 w-44 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-field)] px-2 text-[var(--video-editor-field-text)] outline-none focus:border-[var(--video-editor-focus-border)]"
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
								class="h-7 w-20 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-field)] px-2 font-mono text-[var(--video-editor-field-text)] outline-none focus:border-[var(--video-editor-focus-border)]"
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
							title={`${m.video_editor_delete_marker()} (Shift+M)`}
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
						onpointerdown={(event) => {
							clearHoverPreview();
							if (mediaPlacement.request) return;
							startMarquee(event);
						}}
						onpointermove={rememberTimelinePointer}
						onpointerleave={forgetTimelinePointer}
						onwheel={onTimelineWheel}
						class="editor-protected-surface timeline-scroll relative min-h-24 flex-1 overflow-auto bg-[var(--timeline-track)] pb-2"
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
								<span class="font-medium"
									>{drops.mediaDropPreview?.label ??
										mediaPlacement.request?.payload.label ??
										''}</span
								>
								<span class="ms-1 text-[var(--video-editor-overlay-muted)]">
									{rejectedMove
										? m.video_editor_media_placement_unavailable()
										: !drops.mediaDropPreview
											? m.video_editor_media_placement_instruction()
											: drops.mediaDropPreview.valid
												? m.video_editor_media_placement_ready()
												: m.video_editor_media_placement_unavailable()}
								</span>
							</div>
						{/if}
						<div class="relative select-none" style="width:{timelineWidth}px">
							{#if marquee?.active}
								<div
									class="pointer-events-none absolute z-50 border border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-accent-soft)]"
									style={marqueeStyle()}
									data-timeline-marquee
								></div>
							{/if}
							<!-- Ruler -->
							<div
								class="sticky top-0 z-40 h-6 cursor-ew-resize touch-none border-b border-[var(--video-editor-border)] bg-[var(--timeline-track)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)]"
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
									class="sticky start-0 z-30 h-full border-e border-[var(--video-editor-border)] bg-[var(--timeline-track)]"
									style="width:{TRACK_HEADER_WIDTH}px"
								></div>
								{#each rulerTicks() as tick (tick)}
									<span
										class="absolute bottom-0 border-s border-[var(--video-editor-border)] ps-1 font-mono text-xs text-[var(--video-editor-muted)]"
										style="left:{timelineX(tick)}px"
									>
										{tickLabel(tick)}
									</span>
								{/each}
							</div>
							<div
								class="pointer-events-none sticky top-0 z-50 -mt-6 mb-6 h-0"
								role="group"
								aria-label={m.video_editor_markers_lane()}
							>
								{#each sortedMarkers as marker (marker.id)}
									<button
										type="button"
										class="pointer-events-auto absolute top-0 flex h-6 w-5 -translate-x-1/2 cursor-grab items-start justify-center pt-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-accent-strong)] active:cursor-grabbing [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
										style="left:{timelineX(marker.frame)}px"
										aria-label={`${markers.markerName(marker)}, ${m.video_editor_marker_frame_value({ frame: marker.frame })}`}
										aria-pressed={timelineStore.selectedMarkerId === marker.id}
										title={`${markers.markerName(marker)} · ${m.video_editor_marker_frame_value({ frame: marker.frame })} · ${m.video_editor_marker_keyboard()}`}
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
								{@const renderPlan = timelineRenderPlan(track.id)}
								{@const trackTransitions = visibleTransitionsForTrack(track.id, renderPlan)}
								<div
									class="relative isolate border-b border-[var(--video-editor-border)] {resolvedTrack.visible ===
										false ||
									(track.kind === 'audio' && resolvedTrack.muted)
										? 'bg-[var(--video-editor-control)]'
										: ''} {track.isGroup ? 'z-[31] bg-[var(--video-editor-control-hover)]' : ''}"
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
											itemCount={track.isGroup
												? trackChildren(timelineStore.tracks, track.id).length
												: (timelineStore.itemsByTrackId.get(track.id) ?? []).length}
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
											onrename={(name) => editTrack(() => renameTrack(track.id, name))}
											onreorderpointerdown={(event) => trackReorder.start(event, track.id)}
											onheightpointerdown={(event) => startTrackHeightResize(event, track.id)}
											onheightkeydown={(event) => resizeTrackHeightFromKeyboard(event, track.id)}
											onheightreset={(event) => resetTrackHeight(event, track.id)}
											onvisibility={() =>
												editTrack(
													() => toggleTrackVisibility(track.id),
													track.visible === false ? 'toggleOn' : 'toggleOff'
												)}
											onmute={() =>
												editTrack(
													() => toggleTrackMute(track.id),
													track.muted ? 'toggleOff' : 'toggleOn'
												)}
											onsolo={() =>
												editTrack(
													() => toggleTrackSolo(track.id),
													track.solo ? 'toggleOff' : 'toggleOn'
												)}
											onlock={() =>
												editTrack(
													() => toggleTrackLock(track.id),
													track.locked ? 'toggleOff' : 'toggleOn'
												)}
											onsynclock={() =>
												editTrack(
													() => toggleTrackSyncLock(track.id),
													track.syncLock ? 'toggleOff' : 'toggleOn'
												)}
											ondelete={() => deleteTrack(track.id)}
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
											{selectedItemIds}
											locked={resolvedTrack.locked}
											{timelineX}
											{frameToPx}
											onpointeritem={(event, item) =>
												activeEditTool === 'razor'
													? razorSplitTimelineItem(event, item.id)
													: startDrag(event, item.id, activeEditTool ?? 'move')}
											onselectitem={(event, item) => selectItem(event, item.id)}
										/>
									{/if}
									{#each renderPlan.nativeItems as item (item.id)}
										{@const displayItem = previewedItem(item)}
										{@const pushAvailability =
											activeEditTool === 'track-push' ? trackPushAvailability(item) : 'ready'}
										{@const itemSelected = selectedItemIdSet.has(item.id)}
										{@const syncOffsetFrames = linkedSyncOffset(item)}
										{#if !syncLockPreviewById[item.id]?.hidden}
											<!-- svelte-ignore a11y_no_static_element_interactions -->
											<div
												class="group/timeline-item @container absolute top-1 h-[calc(100%-8px)] touch-none rounded-sm border text-start {itemSelected
													? 'border-[var(--video-editor-accent)] ring-1 ring-[var(--video-editor-accent)]'
													: 'border-transparent'} {resolvedTrack.locked
													? 'opacity-75'
													: ''} {item.disabled ? 'opacity-40 saturate-0' : ''}"
												style={clipStyle(displayItem)}
												data-timeline-item-id={item.id}
												data-clip-disabled={item.disabled ? '' : undefined}
												data-editor-shortcuts-enabled
												use:observeTimelineItem={item.id}
												ondragenter={(event) => drops.previewCatalogDrop(event, item.id)}
												ondragover={(event) => drops.previewCatalogDrop(event, item.id)}
												ondragleave={(event) => drops.leaveCatalogDrop(event, item.id)}
												ondrop={(event) => drops.dropCatalogItem(event, item.id)}
											>
												{#if drops.transitionDropPreview?.hoveredItemId === item.id}
													<div
														class="pointer-events-none absolute inset-y-0 z-40 w-1/3 border border-dashed border-[var(--video-editor-accent-strong)] bg-[var(--video-editor-accent-soft)] {drops
															.transitionDropPreview.edge === 'left'
															? 'start-0 rounded-s-sm'
															: 'end-0 rounded-e-sm'}"
														data-transition-drop-preview
														data-transition-edge={drops.transitionDropPreview.edge}
													></div>
												{/if}
												{#if showKeyframeTicks && item.type === 'video'}
													<TimelineKeyframeTicks item={displayItem} {fps} {pxPerFrame} />
												{/if}
												{#if drops.effectDropTargetIds.includes(item.id)}
													<div
														class="pointer-events-none absolute inset-0 z-40 rounded-sm border border-dashed border-[var(--video-editor-accent)] bg-[var(--video-editor-accent-soft)] shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--video-editor-accent)_35%,transparent)]"
														data-effect-drop-preview
													>
														{#if drops.effectDropHoveredItemId === item.id}
															<span class="sr-only" role="status" aria-live="polite">
																{m.video_editor_effects_drop_ready({
																	count: drops.effectDropTargetIds.length
																})}
															</span>
														{/if}
														{#if drops.effectDropHoveredItemId === item.id && drops.effectDropTargetIds.length > 1}
															<span
																class="absolute end-1 top-1 rounded-full bg-[var(--video-editor-accent)] px-1.5 py-0.5 text-xs font-medium text-[var(--video-editor-accent-text)]"
															>
																{m.video_editor_effects_drop_count({
																	count: drops.effectDropTargetIds.length
																})}
															</span>
														{/if}
													</div>
												{/if}
												<button
													type="button"
													class="absolute inset-0 flex min-w-0 items-center overflow-hidden text-start {activeEditTool ===
													'razor'
														? 'cursor-crosshair'
														: activeEditTool === 'track-push'
															? pushAvailability === 'ready'
																? 'cursor-col-resize'
																: 'cursor-not-allowed'
															: activeEditTool === 'rate-stretch'
																? 'cursor-ew-resize'
																: activeEditTool === 'slip' || activeEditTool === 'slide'
																	? 'cursor-move'
																	: 'cursor-grab active:cursor-grabbing'}"
													aria-pressed={itemSelected}
													aria-label={activeEditTool === 'track-push'
														? `${item.label}. ${m.video_editor_track_push_handle()}`
														: timelineItemAriaLabel(item, syncOffsetFrames)}
													aria-disabled={activeEditTool === 'track-push' &&
														pushAvailability !== 'ready'}
													title={activeEditTool === 'track-push' ? trackPushTitle(item) : undefined}
													onclick={(event) => {
														event.stopPropagation();
														if (event.detail === 0) selectItem(event, item.id);
													}}
													ondblclick={(event) => {
														if (!item.compositionId) return;
														event.stopPropagation();
														void editorCommands.invoke('sequence.open', {
															compositionId: item.compositionId
														});
													}}
													onkeydown={(event) =>
														handleTimelineItemKeydown(event, item, activeEditTool)}
													onpointerdown={(event) =>
														activeEditTool === 'razor'
															? razorSplitTimelineItem(event, item.id)
															: startDrag(event, item.id, activeEditTool ?? 'move')}
												>
													{#if editorSettings.showFilmstrips && item.type === 'video'}
														{@const filmstripTiles = tiles.filmstripTilesFor(displayItem)}
														{#if filmstripTiles}
															<div
																class="pointer-events-none absolute inset-x-0 bottom-0 h-8 overflow-hidden"
																data-filmstrip
															>
																{#each filmstripTiles as tile (tile.slot)}
																	<FilmstripTile
																		bitmap={tiles.filmstripBitmapFor(item.mediaId, tile.index)}
																		url={tile.url}
																		style="left:{tile.x}px;width:{tile.width}px"
																	/>
																{/each}
															</div>
														{/if}
													{/if}
													{#if editorSettings.showFilmstrips && item.type === 'image' && item.mediaId && isAnimatedImageMedia(mediaPool.get(item.mediaId))}
														{@const animationTiles = tiles.animatedImageTilesFor(displayItem)}
														{#if animationTiles}
															<div
																class="pointer-events-none absolute inset-x-0 bottom-0 h-8 overflow-hidden"
																data-filmstrip
															>
																{#each animationTiles as tile (tile.slot)}
																	<FilmstripTile
																		bitmap={tiles.animatedImageBitmapFor(item.mediaId, tile.index)}
																		url={null}
																		style="left:{tile.x}px;width:{tile.width}px"
																	/>
																{/each}
															</div>
														{/if}
													{/if}
													{#if editorSettings.showWaveforms && !displayItem.audioDetached}
														{@const waveform = tiles.timelineWaveform(displayItem)}
														{#if waveform}
															<svg
																class="pointer-events-none absolute bottom-0 h-10 origin-center"
																style="left:{waveform.leftPx}px;width:{waveform.widthPx}px;transform:scaleY({displayItem.type ===
																'audio'
																	? audioVolumeWaveformScale(audio.audioVolumeDb(displayItem))
																	: 1})"
																viewBox="0 0 {waveform.widthPx} {TIMELINE_WAVEFORM_HEIGHT}"
																preserveAspectRatio="none"
																data-waveform-window
																data-render-width={waveform.widthPx}
																data-clip-width={waveform.clipWidthPx}
															>
																<polyline
																	points={waveform.points}
																	fill="none"
																	stroke-opacity="0.85"
																	style="stroke: var(--video-editor-clip-label)"
																	stroke-width="0.6"
																/>
															</svg>
														{/if}
													{/if}
													<span
														class="relative z-10 min-w-0 flex-1 truncate px-2 text-xs text-[var(--video-editor-clip-label)]"
														>{item.label}</span
													>
													{#if syncOffsetFrames !== null}
														<TimelineLinkedSyncBadge
															offsetFrames={syncOffsetFrames}
															{fps}
															clipWidthPx={frameToPx(displayItem.durationInFrames)}
														/>
													{/if}
													{#if item.isReversed}
														<span
															class="relative z-10 me-2 rounded bg-[var(--video-editor-overlay)] px-1 py-0.5 text-xs font-semibold text-[var(--video-editor-overlay-text)]"
															title={m.video_editor_clip_reverse()}
														>
															{m.video_editor_clip_reverse_badge()}
														</span>
													{/if}
												</button>
												<TimelineFadeHandles
													{item}
													selected={itemSelected}
													trackLocked={isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)}
													{activeEditTool}
													{onedit}
												/>
												{#if displayItem.type === 'audio' && itemSelected && activeEditTool === null}
													{@const volumeDb = audio.audioVolumeDb(displayItem)}
													<button
														type="button"
														role="slider"
														class="absolute inset-x-0 z-30 h-3 -translate-y-1/2 cursor-ns-resize touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-clip-label)] [@media(pointer:coarse)]:h-11"
														style="top:{audioVolumeLinePercent(volumeDb)}%"
														aria-label={`${m.video_editor_clip_volume()}: ${formatAudioVolumeDb(volumeDb)}`}
														aria-valuemin={AUDIO_VOLUME_DB_MIN}
														aria-valuemax={AUDIO_VOLUME_DB_MAX}
														aria-valuenow={volumeDb}
														aria-valuetext={formatAudioVolumeDb(volumeDb)}
														onpointerdown={(event) => audio.startAudioVolumeDrag(event, item)}
														onkeydown={(event) => audio.adjustAudioVolumeWithKeyboard(event, item)}
														ondblclick={(event) => {
															event.preventDefault();
															event.stopPropagation();
															audio.setAudioVolumeFromTimeline(item, 0);
														}}
													>
														<span
															class="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[color-mix(in_oklch,var(--video-editor-clip-label)_75%,transparent)] shadow-[0_0_0_1px_color-mix(in_oklch,var(--video-editor-keyframe-outline)_25%,transparent)]"
														></span>
														{#if audio.audioVolumeDrag?.itemId === item.id}
															<span
																class="pointer-events-none absolute end-1 bottom-full mb-1 rounded bg-[var(--video-editor-overlay)] px-1.5 py-0.5 font-mono text-xs text-[var(--video-editor-overlay-text)] shadow-lg"
																data-audio-volume-readout
															>
																{formatAudioVolumeDb(volumeDb)}
															</span>
														{/if}
													</button>
												{/if}
												<button
													type="button"
													class="absolute inset-y-0 start-0 z-20 w-3 max-w-[25%] min-w-0! cursor-ew-resize opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] @max-[8px]:pointer-events-none [@media(pointer:coarse)]:w-11 {activeEditTool ===
													'track-push'
														? pushAvailability === 'ready'
															? 'bg-cyan-400/45 hover:bg-cyan-300/70'
															: 'cursor-not-allowed bg-[color-mix(in_oklch,var(--video-editor-clip-label)_10%,transparent)]'
														: 'bg-[color-mix(in_oklch,var(--video-editor-clip-label)_15%,transparent)] hover:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_40%,transparent)]'}"
													aria-label={activeEditTool === 'track-push'
														? m.video_editor_track_push_handle()
														: activeEditTool === 'rate-stretch'
															? m.video_editor_rate_stretch()
															: m.video_editor_trim_start()}
													aria-disabled={activeEditTool === 'track-push' &&
														pushAvailability !== 'ready'}
													title={activeEditTool === 'track-push'
														? trackPushTitle(item)
														: activeEditTool === 'rate-stretch'
															? m.video_editor_rate_stretch()
															: m.video_editor_trim_keyboard()}
													onkeydown={(event) =>
														applyKeyboardEdit(
															event,
															item,
															activeEditTool === 'rate-stretch'
																? 'rate-stretch-start'
																: activeEditTool === 'track-push'
																	? 'track-push'
																	: 'trim-start'
														)}
													onpointerdown={(event) =>
														startDrag(
															event,
															item.id,
															activeEditTool === 'rate-stretch'
																? 'rate-stretch-start'
																: activeEditTool === 'track-push'
																	? 'track-push'
																	: 'trim-start'
														)}
												></button>
												<button
													type="button"
													class="absolute inset-y-0 end-0 z-20 w-3 max-w-[25%] min-w-0! cursor-ew-resize bg-[color-mix(in_oklch,var(--video-editor-clip-label)_15%,transparent)] opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_40%,transparent)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] @max-[8px]:pointer-events-none [@media(pointer:coarse)]:w-11"
													aria-label={activeEditTool === 'rate-stretch'
														? m.video_editor_rate_stretch()
														: m.video_editor_trim_end()}
													title={activeEditTool === 'rate-stretch'
														? m.video_editor_rate_stretch()
														: m.video_editor_trim_keyboard()}
													onkeydown={(event) =>
														applyKeyboardEdit(
															event,
															item,
															activeEditTool === 'rate-stretch' ? 'rate-stretch-end' : 'trim-end'
														)}
													onpointerdown={(event) =>
														startDrag(
															event,
															item.id,
															activeEditTool === 'rate-stretch' ? 'rate-stretch-end' : 'trim-end'
														)}
												></button>
											</div>
										{/if}
									{/each}
									{#each trackTransitions as transition (transition.id)}
										{@const geometry = transitionGeometry(transition, track.id)}
										{#if geometry && !breakingTransitionPreviewIds.includes(transition.id)}
											<!-- svelte-ignore a11y_no_static_element_interactions -->
											<div
												class="group absolute top-1 z-30 flex h-[calc(100%-8px)] items-start justify-center rounded-sm border bg-[repeating-linear-gradient(135deg,var(--video-editor-accent-soft)_0_4px,transparent_4px_8px)] {selectedTransitionId ===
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
													title={m.video_editor_transition_resize_keyboard()}
													onkeydown={(event) =>
														resizeTransitionWithKeyboard(event, transition, 'left')}
													onpointerdown={(event) =>
														startTransitionResize(event, transition, 'left')}
												></button>
												<button
													type="button"
													class="absolute inset-y-0 -end-3 z-20 w-6 cursor-ew-resize touch-none rounded-e-sm opacity-0 group-hover:opacity-100 hover:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] hover:opacity-100 focus-visible:bg-[color-mix(in_oklch,var(--video-editor-clip-label)_25%,transparent)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-clip-label)] [@media(pointer:coarse)]:-end-[22px] [@media(pointer:coarse)]:w-11"
													aria-label={m.video_editor_transition_resize_end()}
													title={m.video_editor_transition_resize_keyboard()}
													onkeydown={(event) =>
														resizeTransitionWithKeyboard(event, transition, 'right')}
													onpointerdown={(event) =>
														startTransitionResize(event, transition, 'right')}
												></button>
											</div>
										{/if}
									{/each}
									{#if !track.isGroup}<div
											class="absolute inset-x-0 bottom-0 z-50 h-2 cursor-row-resize touch-none bg-transparent focus-visible:bg-[color-mix(in_oklch,var(--video-editor-accent)_25%,transparent)] focus-visible:outline-none [@media(pointer:coarse)]:hidden"
											role="slider"
											tabindex="-1"
											aria-orientation="vertical"
											aria-label={m.video_editor_track_resize({ name: track.name })}
											aria-valuemin={MIN_TRACK_HEIGHT}
											aria-valuemax={MAX_TRACK_HEIGHT}
											aria-valuenow={track.height}
											aria-valuetext={formatTrackHeightText(track.height)}
											title={m.video_editor_track_resize_hint()}
											data-track-resize={track.id}
											data-marquee-ignore
											onpointerdown={(event) => startTrackHeightResize(event, track.id)}
											ondblclick={(event) => resetTrackHeight(event, track.id)}
											onkeydown={(event) => resizeTrackHeightFromKeyboard(event, track.id)}
										></div>{/if}
								</div>
							{/each}

							<!-- Keyframe dopesheet for the selected clip -->
							{#if selectedItem && keyframesOpen}
								{#await import('./timeline-keyframes-panel.svelte') then { default: TimelineKeyframesPanel }}
									<TimelineKeyframesPanel
										bind:this={keyframesPanel}
										{selectedItem}
										{keyframesOpen}
										bind:selectedKeyframe
										bind:keyframeEditorMode
										bind:pendingKeyframeProperty
										{availableKeyframeProperties}
										{keyframeLabel}
										{pxPerFrame}
										{timelineWidth}
										{timelineX}
										{scrollContainer}
										trackHeaderWidth={TRACK_HEADER_WIDTH}
										{setCurrentFrame}
										{onedit}
									/>
								{/await}
							{/if}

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
									class="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-[var(--video-editor-playhead)]"
									style="left:0;transform:translateX({playheadX}px)"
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
			<ContextMenu.Content
				side="bottom"
				class="video-editor-theme max-h-(--bits-context-menu-content-available-height) w-60 overflow-y-auto"
			>
				{#if contextTransition}
					<ContextMenu.Item variant="destructive" onclick={removeContextTransition}>
						{m.video_editor_transition_delete()}
					</ContextMenu.Item>
				{:else if timelineContextTarget?.kind === 'items'}
					<TimelineItemContextMenu
						itemIds={timelineContextTarget.itemIds}
						primaryId={timelineContextTarget.primaryId}
						canFreeze={canFreezeSelectedItem}
						canJoinSelection={canJoinSelectedItems}
						canLinkSelection={canLinkSelectedItems}
						canUnlinkSelection={canUnlinkSelectedItems}
						bentoAvailable={bentoEligibleIds.length >= 2}
						{captionConsolidationTarget}
						{clearableKeyframeCount}
						{lockedAnimatedSelectionCount}
						{freezeFramePending}
						{sceneScanPending}
						{transcriptionPendingItemIds}
						{onedit}
						onconsolidatecaptions={consolidateSelection}
						onjoinitems={joinSelectionItems}
						onjoinselection={joinSelection}
						onopenbento={() => (bentoLayoutOpen = true)}
						onclearkeyframes={openClearKeyframesDialog}
						ondetachaudio={detachItemAudio}
						onlinkselection={linkSelection}
						onunlinkselection={unlinkSelection}
					/>
				{:else if contextMarker}
					<ContextMenu.Item onclick={() => markers.selectMarker(contextMarker)}>
						{markers.markerName(contextMarker)} · {m.video_editor_marker_frame_value({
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
				{:else if contextTrack}
					{@const parentTrack = contextTrack.parentTrackId
						? timelineStore.tracks.find((track) => track.id === contextTrack.parentTrackId)
						: undefined}
					{@const effectiveContextTrack = effectiveTrackState(contextTrack, timelineStore.tracks)}
					{#if !contextTrack.isGroup}
						<ContextMenu.Item disabled={!contextTrackGapsCanClose} onclick={closeContextTrackGaps}>
							{m.video_editor_track_close_all_gaps()}
						</ContextMenu.Item>
						<ContextMenu.Separator />
						<ContextMenu.Sub>
							<ContextMenu.SubTrigger>{m.video_editor_track_add()}</ContextMenu.SubTrigger>
							<ContextMenu.SubContent class="video-editor-theme w-48">
								<ContextMenu.Item onclick={() => addNamedTrack('video')}>
									{m.video_editor_track_add_video()}
								</ContextMenu.Item>
								<ContextMenu.Item onclick={() => addNamedTrack('audio')}>
									{m.video_editor_track_add_audio()}
								</ContextMenu.Item>
							</ContextMenu.SubContent>
						</ContextMenu.Sub>
						<ContextMenu.Item
							disabled={contextEmptyTrackIds.length === 0}
							onclick={removeContextEmptyTracks}
						>
							{m.video_editor_track_delete_empty()}
						</ContextMenu.Item>
						<ContextMenu.Separator />
					{/if}
					<ContextMenu.Item
						disabled={parentTrack?.visible === false}
						onclick={() => editTrack(() => toggleTrackVisibility(contextTrack.id))}
					>
						{effectiveContextTrack.visible
							? m.video_editor_track_hide()
							: m.video_editor_track_show()}
					</ContextMenu.Item>
					<ContextMenu.Item
						disabled={Boolean(parentTrack?.locked)}
						onclick={() => editTrack(() => toggleTrackLock(contextTrack.id))}
					>
						{effectiveContextTrack.locked
							? m.video_editor_track_unlock()
							: m.video_editor_track_lock()}
					</ContextMenu.Item>
					<ContextMenu.Item
						disabled={Boolean(parentTrack?.muted)}
						onclick={() => editTrack(() => toggleTrackMute(contextTrack.id))}
					>
						{effectiveContextTrack.muted
							? m.video_editor_track_unmute()
							: m.video_editor_track_mute()}
					</ContextMenu.Item>
					<ContextMenu.Item
						disabled={Boolean(parentTrack?.solo)}
						onclick={() => editTrack(() => toggleTrackSolo(contextTrack.id))}
					>
						{effectiveContextTrack.solo
							? m.video_editor_track_unsolo()
							: m.video_editor_track_solo()}
					</ContextMenu.Item>
					{#if contextTrack.isGroup}
						<ContextMenu.Item onclick={() => editTrack(() => ungroupTracks(contextTrack.id))}>
							{m.video_editor_track_group_ungroup_hint()}
						</ContextMenu.Item>
					{:else}
						<ContextMenu.Item onclick={() => editTrack(() => toggleTrackSyncLock(contextTrack.id))}>
							{contextTrack.syncLock !== false
								? m.video_editor_track_sync_unlock()
								: m.video_editor_track_sync_lock()}
						</ContextMenu.Item>
					{/if}
					<ContextMenu.Separator />
					<ContextMenu.Item
						variant="destructive"
						disabled={contextTrack.isGroup
							? mediaTracks(timelineStore.tracks).length -
									trackChildren(timelineStore.tracks, contextTrack.id).length <
								1
							: mediaTracks(timelineStore.tracks).length <= 1}
						onclick={() =>
							contextTrack.isGroup
								? requestDeleteGroup(contextTrack.id)
								: deleteTrack(contextTrack.id)}
					>
						{contextTrack.isGroup
							? m.video_editor_track_group_delete()
							: m.video_editor_track_delete()}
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
						<ContextMenu.Shortcut
							>{formatShortcutBinding(keyboardShortcuts.bindings.ADD_MARKER)}</ContextMenu.Shortcut
						>
					</ContextMenu.Item>
					<ContextMenu.Item disabled={!itemClipboardStore.hasItems} onclick={pasteAtContextSpace}>
						{m.video_editor_shortcuts_command_paste()}
						<ContextMenu.Shortcut
							>{formatShortcutBinding(keyboardShortcuts.bindings.PASTE)}</ContextMenu.Shortcut
						>
					</ContextMenu.Item>
					<ContextMenu.Separator />
					<ContextMenu.Item onclick={() => addNamedTrack('video')}>
						{m.video_editor_track_add_video()}
					</ContextMenu.Item>
					<ContextMenu.Item onclick={() => addNamedTrack('audio')}>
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
		items={timelineStore.items}
		onscroll={scrollTimelineFromNavigator}
		onzoom={zoomTimelineFromNavigator}
	/>
</div>

<style>
	.timeline-scroll {
		scrollbar-width: none;
	}
	.timeline-scroll::-webkit-scrollbar {
		display: none;
	}
</style>
