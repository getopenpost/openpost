<!-- Multi-track composited preview with direct transform gizmos. -->
<script module lang="ts">
	/**
	 * Pure next-position map for the Color before/after split slider so the
	 * WAI-ARIA keyboard contract (arrows 1/10 percent, PageUp/PageDown ten
	 * percent, Home/End bounds) is unit-testable without the preview store.
	 * Returns null for unhandled keys so the caller can ignore them without
	 * side effects. Clamping to the 0.05..0.95 slider range stays in
	 * colorPreviewStore.setSplitPosition.
	 */
	/**
	 * Screen-reader readout for the Color before/after split slider so
	 * assistive technology announces e.g. "45%" instead of a bare number,
	 * matching the hue-band slider `${}%`-style unit convention.
	 */
	export function formatSplitPositionText(position: number): string {
		return `${Math.round(position * 100)}%`;
	}

	export function nextSplitKeyboardPosition(
		current: number,
		key: string,
		shiftKey: boolean
	): number | null {
		if (key === 'ArrowLeft') return current - (shiftKey ? 0.1 : 0.01);
		if (key === 'ArrowRight') return current + (shiftKey ? 0.1 : 0.01);
		if (key === 'PageDown') return current - 0.1;
		if (key === 'PageUp') return current + 0.1;
		if (key === 'Home') return 0.05;
		if (key === 'End') return 0.95;
		return null;
	}
</script>

<script lang="ts">
	import { isAbortError } from '#lib/errors.ts';
	import EditorColorMagnifier from '@openpost/ui/components/editor-color-magnifier';
	import { onDestroy, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type {
		ItemTransform,
		KeyframeProperty,
		SpatialBezierTangents,
		TimelineItem,
		TimelineItemCornerPin
	} from '#lib/video-editor/project/types.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import type { EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import { shortcutCommandLabels } from '#lib/video-editor/commands/shortcut-labels.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { sameItems } from '#lib/video-editor/preview/stable-list.ts';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
	import TargetOverlay from './demo/target-overlay.svelte';
	import ActivityReviewSheet from './demo/activity-review-sheet.svelte';
	import { demoSession } from '../demo/session.svelte.ts';
	import { demoFrame } from '../demo/demo-frame.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { getMediaObjectUrl, revokeMediaObjectUrl } from '#lib/video-editor/media/media-source.ts';
	import {
		getAutomaticProxy,
		shouldUseAutomaticProxy
	} from '#lib/video-editor/media/proxy-client.ts';
	import {
		paintOrder,
		planNestedMixdown,
		prepareTransitionBlends,
		transitionBlendsAtFrame
	} from '#lib/video-editor/media/render-plan.ts';
	import { collectMixEntryDuckWindows } from '#lib/video-editor/audio/audio-ducking.ts';
	import {
		resolveAnimatedItemAt,
		type AnimatedItemMotionContext,
		resolveAnimatedItemLocalAt,
		resolvedTransformForItem
	} from '#lib/video-editor/timeline/animated-properties.ts';
	import { worldToLocalTransform } from '#lib/video-editor/timeline/transform-parenting.ts';
	import { removeMotionAnimationLayers } from '#lib/video-editor/timeline/motion-layer-eval.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import {
		createPositionSpatialTangents,
		setAnimatedProperties,
		setPositionAtFrame,
		setPositionSpatialTangents
	} from '#lib/video-editor/timeline/actions/keyframes.ts';
	import {
		setCurrentFrame,
		updateItemProperties
	} from '#lib/video-editor/timeline/actions/items.ts';
	import { setTextContent } from '#lib/video-editor/timeline/actions/text-layout.ts';
	import {
		incomingOpacity,
		outgoingOpacity,
		transitionsStore
	} from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import PreviewLayer from './preview-layer.svelte';
	import PreviewAudioLayer from './preview-audio-layer.svelte';
	import PreviewMixEntryLayer from './preview-mix-entry-layer.svelte';
	import OnCanvasTools from './on-canvas-tools.svelte';
	import SafeAreaOverlay from './safe-area-overlay.svelte';
	import GroupOnCanvasTools from './group-on-canvas-tools.svelte';
	import SpatialEffectPointOverlay from './spatial-effect-point-overlay.svelte';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import {
		collectAdjustmentLayers,
		effectsForItemAtFrame,
		sequenceColorGradeEffectsAtFrame
	} from '#lib/video-editor/effects/adjustment-layers.ts';
	import { isNonNormalBlend } from '#lib/video-editor/effects/gpu/blend-modes.ts';
	import {
		CanvasStackCompositor,
		itemOpacity
	} from '#lib/video-editor/media/canvas-stack-compositor.ts';
	import { scaleItemForCanvas } from '#lib/video-editor/media/render-geometry.ts';
	import type {
		PreviewSourceProvider,
		RegisterPreviewSource
	} from '#lib/video-editor/preview/source-provider.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { withoutColorGradeEffects } from '#lib/video-editor/effects/color-grade.ts';
	import {
		resolveScopeSampleSize,
		scopeCaptureDue,
		scopeSamples
	} from '#lib/video-editor/effects/scope-samples.svelte.ts';
	import { captureScopeSample } from '#lib/video-editor/effects/scope-sample-capture.ts';
	import { showToast } from '#lib/toast.ts';
	import { hasLinkedAudioCompanion } from '#lib/video-editor/audio/transition-crossfade.ts';
	import { resumeAudioMixer } from '#lib/video-editor/audio/audio-mixer.ts';
	import { planPreviewAudioLayers } from '#lib/video-editor/preview/audio-plan.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { shapeMasksForTrack } from '#lib/video-editor/shapes/masks.ts';
	import { hasCornerPin } from '#lib/video-editor/preview/corner-pin.ts';
	import { adaptivePreviewQuality } from '#lib/video-editor/preview/adaptive-preview-quality.svelte.ts';
	import { filmstripCache } from '#lib/video-editor/media/filmstrip-client.ts';
	import {
		prewarmPreviewFrame,
		warmPreviewDecoder
	} from '#lib/video-editor/preview/decoder-prewarm-client.ts';
	import {
		collectPreviewPrewarmTargets,
		previewPrewarmPlanningFrame
	} from '#lib/video-editor/preview/prewarm-plan.ts';
	import type { CanvasAnimatedValues } from '#lib/video-editor/preview/on-canvas-tools.ts';
	import { previewDiagnostics } from '#lib/video-editor/preview/diagnostics.svelte.ts';
	import { spatialEffectEditorStore } from '#lib/video-editor/preview/spatial-effect-editor.svelte.ts';
	import EditPreviewOverlay from './edit-preview-overlay.svelte';
	import ShuttleIndicator from './shuttle-indicator.svelte';
	import { getSpatialPointEffectConfig } from '#lib/video-editor/effects/spatial-point-editor.ts';
	import {
		resolveTimelinePreviewFrame,
		timelinePreviewScrub
	} from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { executeAtomicBoolean } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import {
		changedGroupTransformValues,
		GROUP_TRANSFORM_PROPERTIES,
		initializeGroupTransform,
		translateGroup,
		type GroupTransform
	} from '#lib/video-editor/preview/group-transform.ts';
	import {
		canvasLayersAtPoint,
		canvasPointFromClient,
		type CanvasLayerCandidate
	} from '#lib/video-editor/preview/canvas-layer-picker.ts';
	import {
		GROUP_TEXT_ANIMATED_PROPERTY_SET,
		planGroupTextScale
	} from '#lib/video-editor/preview/group-text-scale.ts';
	import { activeVectorKeyframes } from '#lib/video-editor/timeline/vector-keyframes.ts';
	import * as ContextMenu from '@openpost/ui/components/context-menu';

	const MAX_STACK_PREVIEW_PIXELS = 1920 * 1080;

	let {
		selectedItemId = $bindable(null),
		selectedItemIds = $bindable([]),
		showTransformControls = true,
		ondeselect = () => undefined,
		onedit
	}: {
		selectedItemId?: string | null;
		selectedItemIds?: string[];
		showTransformControls?: boolean;
		ondeselect?: () => void;
		onedit: () => void;
	} = $props();
	const project = $derived(editorSession.project);
	const canvasWidth = $derived(sequenceStore.activeWidth);
	const canvasHeight = $derived(sequenceStore.activeHeight);
	const canvasBackground = $derived(
		sequenceStore.activeSequence?.backgroundColor ??
			sequenceStore.rootResolution.backgroundColor ??
			'#000000'
	);
	const aspect = $derived(`${canvasWidth} / ${canvasHeight}`);
	const displayFrame = $derived(resolveTimelinePreviewFrame($timelinePreviewScrub, playhead.frame));
	const prewarmPlanningFrame = $derived(
		previewPrewarmPlanningFrame(displayFrame, editorSession.fps)
	);
	const PREPARED_VIDEO_LOOKAHEAD_SECONDS = 2.5;
	const VISUAL_ITEM_TYPES: ReadonlySet<TimelineItem['type']> = new Set([
		'video',
		'image',
		'lottie',
		'text',
		'subtitle',
		'shape',
		'composition',
		'background'
	]);
	const MAX_PREPARED_VIDEO_LAYERS = 2;
	const previewRenderScale = $derived(
		previewPlaybackSettings.previewQuality === 'auto' ? adaptivePreviewQuality.scale : 1
	);
	let urls = $state.raw<Record<string, string>>({});
	const requestedMediaIds = new Set<string>();
	let proxyUrls = $state.raw<Record<string, string>>({});
	let proxyBlobs = $state.raw<Record<string, Blob>>({});
	let proxyProgress = $state.raw<Record<string, number>>({});
	const attemptedProxyIds = new Set<string>();
	const proxyControllers = new Map<string, AbortController>();
	let destroyed = false;
	let viewport = $state<HTMLDivElement | null>(null);
	let draftTransform = $state.raw<ItemTransform | null>(null);
	let groupDraftTransforms = $state.raw<Record<string, GroupTransform> | null>(null);
	let draftCrop = $state.raw<NonNullable<TimelineItem['crop']> | null>(null);
	let draftCornerPin = $state.raw<TimelineItemCornerPin | null>(null);
	let editingText = $state(false);
	let isPlaying = $state(editorSession.clock.isPlaying);
	let shuttleRate = $state(editorSession.clock.playbackRate);
	let stackCanvas = $state<HTMLCanvasElement | null>(null);
	let stackCompositor = $state<CanvasStackCompositor | null>(null);
	let compareCanvas = $state<HTMLCanvasElement | null>(null);
	let compareCompositor = $state<CanvasStackCompositor | null>(null);
	let stackWidth = $state(1);
	let stackHeight = $state(1);
	let pickerOverlay = $state<HTMLButtonElement | null>(null);
	let pickerImage = $state.raw<ImageData | null>(null);
	let pickerPixelX = $state(0);
	let pickerPixelY = $state(0);
	let pickerX = $state(0);
	let pickerY = $state(0);
	let pickerColor = $state<{ r: number; g: number; b: number } | null>(null);
	let canvasContextOpen = $state(false);
	let canvasContextLayers = $state.raw<CanvasLayerCandidate[]>([]);
	let lastStackScopeAt = Number.NEGATIVE_INFINITY;
	let stackFrameRequest: number | null = null;
	let pendingStackInputs: {
		items: TimelineItem[];
		layers: typeof adjustmentLayers;
		orders: typeof trackOrderById;
		width: number;
		height: number;
	} | null = null;
	const sourceProviders = new Map<string, PreviewSourceProvider>();
	const orderedItems = $derived(paintOrder(timelineStore.items, timelineStore.tracks));
	const preparedTransitions = $derived(
		prepareTransitionBlends(
			transitionsStore.list,
			new Map(orderedItems.map((item) => [item.id, item]))
		)
	);
	const activeTransitions = $derived(transitionBlendsAtFrame(preparedTransitions, displayFrame));
	// These lists are recomputed every displayed frame. Returning the previous
	// array while membership is unchanged keeps keyed blocks and downstream
	// derived values from re-running per frame.
	const visualItems = $derived(orderedItems.filter((item) => VISUAL_ITEM_TYPES.has(item.type)));
	const videoItems = $derived(orderedItems.filter((item) => item.type === 'video'));
	let previousActiveItems: TimelineItem[] = [];
	const activeItems = $derived.by(() => {
		const frame = displayFrame;
		const next = visualItems.filter(
			(item) =>
				!item.disabled &&
				((frame >= item.from && frame < item.from + item.durationInFrames) ||
					activeTransitions.has(item.id))
		);
		previousActiveItems = sameItems(previousActiveItems, next);
		return previousActiveItems;
	});
	const activeItemIds = $derived(new Set(activeItems.map((item) => item.id)));
	// Keep the nearest cuts decoded before they become visible. Mounting a video
	// at its first displayed frame leaves a blank while its initial seek settles.
	let previousMountedItems: TimelineItem[] = [];
	const mountedItems = $derived.by(() => {
		const frame = displayFrame;
		const lookahead = editorSession.fps * PREPARED_VIDEO_LOOKAHEAD_SECONDS;
		const mountedIds = new Set(activeItemIds);
		const nearby: Array<{ item: TimelineItem; distance: number }> = [];
		for (const item of videoItems) {
			if (activeItemIds.has(item.id)) continue;
			const distance = Math.min(
				Math.abs(item.from - frame),
				Math.abs(item.from + item.durationInFrames - 1 - frame)
			);
			if (distance <= lookahead) nearby.push({ item, distance });
		}
		nearby.sort((left, right) => left.distance - right.distance);
		for (const { item } of nearby.slice(0, MAX_PREPARED_VIDEO_LAYERS)) mountedIds.add(item.id);
		previousMountedItems = sameItems(
			previousMountedItems,
			orderedItems.filter((item) => mountedIds.has(item.id))
		);
		return previousMountedItems;
	});
	const preparedAudioLayers = $derived(
		planPreviewAudioLayers({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			transitions: transitionsStore.list,
			itemById: timelineStore.itemById,
			fps: editorSession.fps,
			busAudioEq: timelineStore.busAudioEq,
			mediaEntry: (mediaId) => mediaPool.entry(mediaId)
		})
	);
	// Keep keyed layer props tied to the item, not a newly prepared window object.
	let previousActiveAudioItems: TimelineItem[] = [];
	const activeAudioItems = $derived.by(() => {
		const frame = playhead.frame;
		previousActiveAudioItems = sameItems(
			previousActiveAudioItems,
			preparedAudioLayers
				.filter(({ startFrame, endFrame }) => frame >= startFrame && frame < endFrame)
				.map(({ item }) => item)
		);
		return previousActiveAudioItems;
	});
	const previewMixPlan = $derived(
		planNestedMixdown(
			timelineStore.items,
			timelineStore.tracks,
			editorSession.fps,
			transitionsStore.list,
			sequenceStore.compositions
		)
	);
	const previewDuckWindows = $derived(collectMixEntryDuckWindows(previewMixPlan));
	const nestedMixEntries = $derived(
		previewMixPlan.filter(
			(entry) =>
				entry.itemId.includes('/') && mediaPool.get(entry.mediaId)?.audioCodecSupported !== false
		)
	);
	let previousActiveNestedMixEntries: typeof nestedMixEntries = [];
	const activeNestedMixEntries = $derived.by(() => {
		const seconds = playhead.frame / editorSession.fps;
		previousActiveNestedMixEntries = sameItems(
			previousActiveNestedMixEntries,
			nestedMixEntries.filter(
				(entry) =>
					seconds >= entry.whenSeconds && seconds < entry.whenSeconds + entry.durationSeconds
			)
		);
		return previousActiveNestedMixEntries;
	});
	const motionContext: AnimatedItemMotionContext = $derived({
		fps: timelineStore.fps,
		frameWidth: canvasWidth,
		frameHeight: canvasHeight,
		items: timelineStore.items,
		itemById: timelineStore.itemById
	});
	const trackOrderById = $derived(
		new Map(timelineStore.tracks.map((track) => [track.id, track.order]))
	);
	const adjustmentLayers = $derived(
		collectAdjustmentLayers(timelineStore.items, timelineStore.tracks)
	);
	const needsStackedComposition = $derived(
		!!demoSession.preview ||
			activeItems.some((item) => item.demo || item.clipShadow || item.callout) ||
			activeTransitions.size > 0 ||
			adjustmentLayers.some(({ layer }) => layer.sequenceColorGrade === true) ||
			colorPreviewStore.comparisonMode !== 'after' ||
			colorPreviewStore.activePicker !== null ||
			colorPreviewStore.frameCaptureItemId !== null ||
			draftCornerPin !== null ||
			activeItems.some((item) => item.type === 'background') ||
			activeItems.some((item) => item.type === 'shape' && item.isMask === true) ||
			activeItems.some((item) => hasCornerPin(item.cornerPin)) ||
			activeItems.some(
				(item) =>
					Math.abs(resolveAnimatedItemAt(item, displayFrame, motionContext).crop?.softness ?? 0) >
					0.0001
			) ||
			activeItems.some(
				(item) =>
					isNonNormalBlend(item.blendMode) &&
					(resolveAnimatedItemAt(item, displayFrame, motionContext).transform?.opacity ?? 1) > 0
			)
	);
	const selectedItem = $derived(
		selectedItemId ? activeItems.find((item) => item.id === selectedItemId) : undefined
	);
	const selectedResolved = $derived(
		selectedItem ? resolveAnimatedItemAt(selectedItem, displayFrame, motionContext) : undefined
	);
	const selectedItems = $derived(activeItems.filter((item) => selectedItemIds.includes(item.id)));
	const demoTarget = $derived.by(() => {
		const id = demoSession.target?.itemId;
		if (!id || !(selectedItemId === id || selectedItemIds.includes(id))) return;
		const item = timelineStore.itemById.get(id);
		return item && resolveAnimatedItemAt(item, displayFrame, motionContext);
	});
	const selectedResolvedItems = $derived(
		selectedItems.map((item) => resolveAnimatedItemAt(item, displayFrame, motionContext))
	);
	const groupSelectionLocked = $derived(
		selectedItems.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
	);
	const selectedTrackLocked = $derived(
		selectedItem ? isTrackEffectivelyLocked(selectedItem.trackId, timelineStore.tracks) : false
	);
	const canvasContextDisabled = $derived(
		editingText || colorPreviewStore.activePicker !== null || spatialEffectEditorStore.isEditing
	);
	// Only the canvas context menu needs every layer's resolved bounds; build them on open.
	const canvasLayerCandidates = (): CanvasLayerCandidate[] =>
		activeItems.map((item) => ({
			item,
			trackName:
				timelineStore.tracks.find((track) => track.id === item.trackId)?.name ?? item.trackId,
			transform: resolvedTransformForItem(
				resolveAnimatedItemAt(item, displayFrame, motionContext),
				canvasWidth,
				canvasHeight
			)
		}));
	const spatialEditingSelected = $derived(
		spatialEffectEditorStore.isEditing &&
			spatialEffectEditorStore.editingItemId === selectedItem?.id
	);
	const timelineMediaIds = $derived(
		new Set(timelineStore.items.flatMap((item) => (item.mediaId ? [item.mediaId] : [])))
	);
	const diagnosticSnapshot = $derived(previewDiagnostics.snapshot);
	const diagnosticClip = $derived(selectedItem?.type === 'video' ? selectedItem : undefined);

	$effect(() => {
		filmstripCache.prewarm();
		warmPreviewDecoder();
	});

	$effect(() => {
		for (const media of mediaPool.mediaList) {
			if (urls[media.id]) continue;
			requestedMediaIds.add(media.id);
			void getMediaObjectUrl(media)
				.then((url) => {
					if (destroyed) return;
					urls = { ...urls, [media.id]: url };
				})
				.catch(() => undefined);
		}
	});

	$effect(() => {
		const usedMedia = timelineMediaIds;
		for (const [mediaId, controller] of proxyControllers) {
			const media = mediaPool.get(mediaId);
			if (
				!usedMedia.has(mediaId) ||
				!media ||
				!shouldUseAutomaticProxy(media, previewPlaybackSettings.previewQuality)
			) {
				controller.abort();
				proxyControllers.delete(mediaId);
			}
		}
		for (const media of mediaPool.mediaList) {
			if (
				!usedMedia.has(media.id) ||
				!shouldUseAutomaticProxy(media, previewPlaybackSettings.previewQuality) ||
				attemptedProxyIds.has(media.id)
			)
				continue;
			attemptedProxyIds.add(media.id);
			const controller = new AbortController();
			proxyControllers.set(media.id, controller);
			proxyProgress = { ...proxyProgress, [media.id]: 0 };
			void getAutomaticProxy(
				media,
				(progress) => {
					if (!destroyed) proxyProgress = { ...proxyProgress, [media.id]: progress };
				},
				controller.signal
			)
				.then((blob) => {
					if (destroyed) return;
					const previous = proxyUrls[media.id];
					if (previous) URL.revokeObjectURL(previous);
					proxyUrls = { ...proxyUrls, [media.id]: URL.createObjectURL(blob) };
					proxyBlobs = { ...proxyBlobs, [media.id]: blob };
					proxyProgress = { ...proxyProgress, [media.id]: 1 };
				})
				.catch((error) => {
					if (destroyed) return;
					if (isAbortError(error)) {
						attemptedProxyIds.delete(media.id);
					}
					const remaining = { ...proxyProgress };
					delete remaining[media.id];
					proxyProgress = remaining;
				})
				.finally(() => {
					if (proxyControllers.get(media.id) === controller) proxyControllers.delete(media.id);
				});
		}
	});

	$effect(() => {
		if (previewPlaybackSettings.previewQuality !== 'auto') return;
		const targets = collectPreviewPrewarmTargets({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			currentFrame: prewarmPlanningFrame,
			minimumBoundaryFrame: untrack(() => displayFrame),
			fps: editorSession.fps,
			transitions: transitionsStore.list,
			compositions: sequenceStore.compositions
		});
		for (const target of targets) {
			const media = mediaPool.get(target.mediaId);
			if (!media || mediaPool.entry(target.mediaId)?.status !== 'ready') continue;
			void prewarmPreviewFrame(media, target.timestampSeconds, proxyBlobs[target.mediaId]);
		}
	});

	onDestroy(() => {
		destroyed = true;
		for (const controller of proxyControllers.values()) controller.abort();
		proxyControllers.clear();
		if (stackFrameRequest !== null) cancelAnimationFrame(stackFrameRequest);
		stackFrameRequest = null;
		for (const id of requestedMediaIds) revokeMediaObjectUrl(id);
		for (const url of Object.values(proxyUrls)) URL.revokeObjectURL(url);
		const editingItemId = spatialEffectEditorStore.editingItemId;
		const editingEffectId = spatialEffectEditorStore.editingEffectId;
		if (editingItemId && editingEffectId) {
			colorPreviewStore.clearEffectDraft(editingItemId, editingEffectId);
		}
		spatialEffectEditorStore.stopEditing();
	});

	$effect(() => {
		if (!spatialEffectEditorStore.isEditing) return;
		const editingItemId = spatialEffectEditorStore.editingItemId;
		const editingEffectId = spatialEffectEditorStore.editingEffectId;
		const effect = selectedItem?.effects?.find((candidate) => candidate.id === editingEffectId);
		if (
			editingItemId === selectedItem?.id &&
			effect?.type === 'gpu' &&
			effect.enabled &&
			getSpatialPointEffectConfig(effect.effectId) &&
			!selectedTrackLocked
		)
			return;
		if (editingItemId && editingEffectId) {
			colorPreviewStore.clearEffectDraft(editingItemId, editingEffectId);
		}
		spatialEffectEditorStore.stopEditing();
	});

	$effect(() => {
		previewDiagnostics.setPlaying(editorSession.clock.isPlaying);
		shuttleRate = editorSession.clock.playbackRate;
		const syncPlay = () => {
			isPlaying = true;
			shuttleRate = editorSession.clock.playbackRate;
			previewDiagnostics.setPlaying(true);
		};
		const syncPause = () => {
			isPlaying = false;
			shuttleRate = editorSession.clock.playbackRate;
			previewDiagnostics.setPlaying(false);
			adaptivePreviewQuality.reset();
			scheduleStackFrame();
		};
		const syncRate = () => {
			shuttleRate = editorSession.clock.playbackRate;
		};
		const sampleFrame = (frame: number) => {
			if (editorSession.clock.isPlaying) {
				previewDiagnostics.recordFrame(
					frame,
					performance.now(),
					editorSession.fps,
					editorSession.clock.playbackRate
				);
			}
			if (previewPlaybackSettings.previewQuality !== 'auto' || !editorSession.clock.isPlaying)
				return;
			adaptivePreviewQuality.recordFrame(
				frame,
				performance.now(),
				editorSession.fps,
				editorSession.clock.playbackRate
			);
		};
		const offRate = editorSession.clock.on('ratechange', syncRate);
		const offPlay = editorSession.clock.on('play', syncPlay);
		const offPause = editorSession.clock.on('pause', syncPause);
		const offFrame = editorSession.clock.on('framechange', sampleFrame);
		return () => {
			offRate();
			offPlay();
			offPause();
			offFrame();
		};
	});

	$effect(() => {
		if (previewPlaybackSettings.previewQuality === 'full') adaptivePreviewQuality.reset();
	});

	function transitionOpacity(item: TimelineItem): number {
		const state = activeTransitions.get(item.id);
		if (state?.outgoingId === item.id) return outgoingOpacity(state.type, state.progress);
		if (state?.incomingId === item.id) return incomingOpacity(state.type, state.progress);
		return 1;
	}

	function effectiveEffects(
		item: TimelineItem,
		layers = adjustmentLayers,
		orders = trackOrderById,
		frame = displayFrame,
		excludedColorGradeItemIds: ReadonlySet<string> = new Set()
	) {
		return colorPreviewStore.applyEffectDraft(
			item.id,
			effectsForItemAtFrame(
				item,
				orders.get(item.trackId) ?? 0,
				layers,
				frame,
				excludedColorGradeItemIds
			)
		);
	}

	function sequenceOutputEffects(frame: number, excludedColorGradeItemIds = new Set<string>()) {
		return adjustmentLayers
			.filter(({ layer }) => layer.sequenceColorGrade === true)
			.toSorted((left, right) => left.trackOrder - right.trackOrder)
			.flatMap(({ layer }) => {
				const effects = colorPreviewStore.applyEffectDraft(
					layer.id,
					sequenceColorGradeEffectsAtFrame([{ layer, trackOrder: 0 }], frame)
				);
				return excludedColorGradeItemIds.has(layer.id)
					? withoutColorGradeEffects(effects)
					: effects;
			})
			.filter((effect) => effect.enabled);
	}

	const registerPreviewSource: RegisterPreviewSource = (itemId, provider) => {
		if (provider) sourceProviders.set(itemId, provider);
		else sourceProviders.delete(itemId);
		scheduleStackFrame();
	};

	function scheduleStackFrame(): void {
		if (!needsStackedComposition) return;
		pendingStackInputs = {
			items: activeItems,
			layers: adjustmentLayers,
			orders: trackOrderById,
			width: stackWidth,
			height: stackHeight
		};
		if (stackFrameRequest !== null) return;
		stackFrameRequest = requestAnimationFrame(() => {
			stackFrameRequest = null;
			renderStackFrame();
		});
	}

	$effect(() => {
		void displayFrame;
		void colorPreviewStore.comparisonMode;
		void colorPreviewStore.comparisonItemIds;
		// Timeline edits publish new item objects, so these lists change identity
		// whenever an active item or adjustment layer changes (effects, mask
		// settings). Read them here because the animation-frame callback is not reactive.
		void activeItems;
		void adjustmentLayers;
		scheduleStackFrame();
	});

	function renderStackFrame(): void {
		const stack = stackCompositor;
		const compare = compareCompositor;
		const projectState = project;
		const inputs = pendingStackInputs;
		if (!stack || !projectState || !inputs || !needsStackedComposition) return;
		const renderStartedAt = performance.now();
		stack.beginFrame(inputs.width, inputs.height, canvasBackground);
		const comparisonMode = colorPreviewStore.comparisonMode;
		const comparisonItemIds = new Set(colorPreviewStore.comparisonItemIds);
		if (comparisonMode === 'split' && compare) {
			compare.beginFrame(inputs.width, inputs.height, canvasBackground);
		}
		const frame = displayFrame;
		const resolveVisualItem = (item: TimelineItem, beforeColor: boolean) => {
			const baseResolved = resolveAnimatedItemAt(item, frame, motionContext);
			const directDraft = item.id === selectedItemId;
			const resolved = scaleItemForCanvas(
				{
					...baseResolved,
					effects: effectiveEffects(
						item,
						inputs.layers,
						inputs.orders,
						frame,
						beforeColor ? comparisonItemIds : new Set()
					),
					cornerPin: directDraft
						? (draftCornerPin ?? baseResolved.cornerPin)
						: baseResolved.cornerPin,
					transform: directDraft
						? (draftTransform ?? baseResolved.transform)
						: baseResolved.transform,
					crop: directDraft ? (draftCrop ?? baseResolved.crop) : baseResolved.crop
				},
				inputs.width / canvasWidth,
				inputs.height / canvasHeight
			);
			const preview = demoSession.preview;
			if (preview?.itemId === item.id)
				resolved.demo = {
					...(resolved.demo?.role === 'screen' ? resolved.demo : undefined),
					role: 'screen',
					focus: [preview.focus]
				};
			return demoFrame(resolved, {
				width: inputs.width,
				height: inputs.height,
				frame,
				fps: timelineStore.fps,
				items: timelineStore.items,
				tracks: timelineStore.pointerTracks,
				resolve: (i) =>
					scaleItemForCanvas(
						resolveAnimatedItemAt(i, frame, motionContext),
						inputs.width / canvasWidth,
						inputs.height / canvasHeight
					)
			});
		};
		const activeMasks = inputs.items
			.filter((item) => item.type === 'shape' && item.isMask === true)
			.map((item) => resolveVisualItem(item, false));
		const resolveParticipant = (item: TimelineItem, beforeColor: boolean) => {
			if (editingText && item.id === selectedItemId) return null;
			if (item.type === 'shape' && item.isMask === true) return null;
			const source = sourceProviders.get(item.id)?.() ?? null;
			if (!source && item.type !== 'background') return null;
			const resolved = resolveVisualItem(item, beforeColor);
			return {
				source,
				item: resolved,
				alpha: itemOpacity(resolved),
				masks: shapeMasksForTrack(activeMasks, inputs.orders.get(item.trackId) ?? 0, inputs.orders)
			};
		};
		const renderedTransitions = new Set<string>();
		for (const item of inputs.items) {
			const activeTransition = activeTransitions.get(item.id);
			if (activeTransition) {
				if (renderedTransitions.has(activeTransition.transition.id)) continue;
				const outgoingItem = inputs.items.find(
					(candidate) => candidate.id === activeTransition.outgoingId
				);
				const incomingItem = inputs.items.find(
					(candidate) => candidate.id === activeTransition.incomingId
				);
				if (!outgoingItem || !incomingItem) continue;
				const outgoing = resolveParticipant(outgoingItem, comparisonMode === 'before');
				const incoming = resolveParticipant(incomingItem, comparisonMode === 'before');
				if (!outgoing || !incoming) continue;
				stack.compositeTransition(
					outgoing,
					incoming,
					activeTransition.transition,
					activeTransition.progress,
					frame / editorSession.fps
				);
				if (comparisonMode === 'split' && compare) {
					const beforeOutgoing = resolveParticipant(outgoingItem, true);
					const beforeIncoming = resolveParticipant(incomingItem, true);
					if (beforeOutgoing && beforeIncoming) {
						compare.compositeTransition(
							beforeOutgoing,
							beforeIncoming,
							activeTransition.transition,
							activeTransition.progress,
							frame / editorSession.fps
						);
					}
				}
				renderedTransitions.add(activeTransition.transition.id);
				continue;
			}
			const participant = resolveParticipant(item, comparisonMode === 'before');
			if (!participant || participant.alpha <= 0) continue;
			stack.compositeLayer(
				participant.source,
				participant.item,
				participant.alpha,
				frame / editorSession.fps,
				participant.masks
			);
			if (comparisonMode === 'split' && compare) {
				const beforeParticipant = resolveParticipant(item, true);
				if (beforeParticipant) {
					compare.compositeLayer(
						beforeParticipant.source,
						beforeParticipant.item,
						beforeParticipant.alpha,
						frame / editorSession.fps,
						beforeParticipant.masks
					);
				}
			}
		}
		stack.applyOutputEffects(
			sequenceOutputEffects(frame, comparisonMode === 'before' ? comparisonItemIds : new Set()),
			frame / editorSession.fps
		);
		if (comparisonMode === 'split' && compare) {
			compare.applyOutputEffects(
				sequenceOutputEffects(frame, comparisonItemIds),
				frame / editorSession.fps
			);
		}
		publishStackScope(stackCanvas);
		const gpu = stack.diagnostics();
		previewDiagnostics.setGpuStatus(gpu.webgl2Ready, gpu.webgpuTransitionsReady);
		previewDiagnostics.recordTransitionSession(activeTransitions.size > 0);
		previewDiagnostics.setRenderSource(activeTransitions.size > 0 ? 'transition' : 'player');
		previewDiagnostics.recordRender(performance.now() - renderStartedAt, stack.failureReason());
	}

	function publishStackScope(canvas: HTMLCanvasElement | null): void {
		const sampleItemId =
			colorPreviewStore.frameCaptureItemId ?? colorPreviewStore.scopeSampleItemId;
		if (!canvas || !sampleItemId) return;
		const now = performance.now();
		const captureRequested = colorPreviewStore.frameCaptureItemId === sampleItemId;
		if (!captureRequested && !scopeCaptureDue(lastStackScopeAt, now, isPlaying)) return;
		lastStackScopeAt = now;
		const { width, height } = resolveScopeSampleSize(isPlaying);
		if (scopeSamples.gpuReader && !captureRequested) {
			scopeSamples.publishBitmap(sampleItemId, canvas, width, height);
			return;
		}
		const sample = captureScopeSample(canvas, width, height, captureRequested);
		if (!sample) {
			scopeSamples.clear(sampleItemId);
			return;
		}
		scopeSamples.publishCanvas(sampleItemId, sample.canvas, sample.image);
		if (sample.image) colorPreviewStore.resolveFrameCapture(sampleItemId, sample.image);
	}

	$effect(() => {
		const node = viewport;
		const renderScale = previewRenderScale;
		if (!node) return;
		let resizeFrame: number | null = null;
		const updateSize = () => {
			const rect = node.getBoundingClientRect();
			const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
			const viewportScale = Math.min(
				1,
				Math.max(1, rect.width * pixelRatio) / canvasWidth,
				Math.max(1, rect.height * pixelRatio) / canvasHeight
			);
			let nextWidth = Math.max(1, Math.round(canvasWidth * viewportScale * renderScale));
			let nextHeight = Math.max(1, Math.round(canvasHeight * viewportScale * renderScale));
			const pixelCount = nextWidth * nextHeight;
			if (pixelCount > MAX_STACK_PREVIEW_PIXELS) {
				const reduction = Math.sqrt(MAX_STACK_PREVIEW_PIXELS / pixelCount);
				nextWidth = Math.max(1, Math.round(nextWidth * reduction));
				nextHeight = Math.max(1, Math.round(nextHeight * reduction));
			}
			stackWidth = nextWidth;
			stackHeight = nextHeight;
			scheduleStackFrame();
		};
		const scheduleSize = () => {
			if (resizeFrame !== null) return;
			resizeFrame = requestAnimationFrame(() => {
				resizeFrame = null;
				updateSize();
			});
		};
		const observer = new ResizeObserver(scheduleSize);
		observer.observe(node);
		scheduleSize();
		return () => {
			observer.disconnect();
			if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
		};
	});

	$effect(() => {
		const canvas = compareCanvas;
		if (!canvas || colorPreviewStore.comparisonMode !== 'split') return;
		const stack = new CanvasStackCompositor(canvas, true, {
			referenceSize: { width: canvasWidth, height: canvasHeight }
		});
		compareCompositor = stack;
		scheduleStackFrame();
		return () => {
			stack.dispose();
			if (compareCompositor === stack) compareCompositor = null;
		};
	});

	$effect(() => {
		const canvas = stackCanvas;
		if (!canvas || !needsStackedComposition) return;
		const stack = new CanvasStackCompositor(canvas, true, {
			referenceSize: { width: canvasWidth, height: canvasHeight }
		});
		stackCompositor = stack;
		scheduleStackFrame();
		return () => {
			stack.dispose();
			if (stackCompositor === stack) stackCompositor = null;
		};
	});

	$effect(() => {
		const stack = stackCompositor;
		const gpu = stack?.diagnostics() ?? {
			webgl2Ready: false,
			webgpuTransitionsReady: false
		};
		previewDiagnostics.updateRuntime({
			renderPath: needsStackedComposition ? 'composited' : 'direct',
			renderWidth: stackWidth,
			renderHeight: stackHeight,
			activeLayers: activeItems.length,
			qualityMode: previewPlaybackSettings.previewQuality,
			qualityScale: previewRenderScale,
			readyProxies: Object.keys(proxyUrls).length,
			pendingProxies: Object.values(proxyProgress).filter((progress) => progress < 1).length,
			webgl2Ready: gpu.webgl2Ready,
			webgpuTransitionsReady: gpu.webgpuTransitionsReady
		});
		if (!needsStackedComposition) {
			previewDiagnostics.recordTransitionSession(activeTransitions.size > 0);
			previewDiagnostics.setRenderSource(activeTransitions.size > 0 ? 'transition' : 'player');
			previewDiagnostics.recordRender(null, null);
		}
	});

	$effect(() => {
		if (!needsStackedComposition) return;
		scheduleStackFrame();
		const offFrame = editorSession.clock.on('framechange', scheduleStackFrame);
		const offPlay = editorSession.clock.on('play', scheduleStackFrame);
		return () => {
			offFrame();
			offPlay();
		};
	});

	$effect(() => {
		const picker = colorPreviewStore.activePicker;
		if (!picker) {
			pickerImage = null;
			pickerColor = null;
			return;
		}
		requestAnimationFrame(() => pickerOverlay?.focus());
	});

	$effect(() => {
		const captureItemId = colorPreviewStore.frameCaptureItemId;
		if (captureItemId) scheduleStackFrame();
	});

	function setSplitFromClientX(clientX: number): void {
		if (!viewport) return;
		const rect = viewport.getBoundingClientRect();
		if (rect.width <= 0) return;
		colorPreviewStore.setSplitPosition((clientX - rect.left) / rect.width);
	}

	function startSplitDrag(event: PointerEvent): void {
		event.preventDefault();
		event.stopPropagation();
		if (event.currentTarget instanceof HTMLButtonElement) {
			event.currentTarget.setPointerCapture?.(event.pointerId);
		}
		setSplitFromClientX(event.clientX);
	}

	function moveSplit(event: PointerEvent): void {
		if (event.buttons !== 1) return;
		setSplitFromClientX(event.clientX);
	}

	function splitKeydown(event: KeyboardEvent): void {
		const next = nextSplitKeyboardPosition(
			colorPreviewStore.splitPosition,
			event.key,
			event.shiftKey
		);
		if (next === null) return;
		event.preventDefault();
		colorPreviewStore.setSplitPosition(next);
	}

	function samplePicker(event: PointerEvent): { r: number; g: number; b: number } | null {
		const active = scopeSamples.current;
		if (!viewport || !active || active.itemId !== selectedItemId) return null;
		const image = scopeSamples.readImage(active);
		if (!image) return null;
		const rect = viewport.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
		const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
		const pixelX = Math.min(image.width - 1, Math.floor(x * image.width));
		const pixelY = Math.min(image.height - 1, Math.floor(y * image.height));
		const offset = (pixelY * image.width + pixelX) * 4;
		const color = {
			r: (image.data[offset] ?? 0) / 255,
			g: (image.data[offset + 1] ?? 0) / 255,
			b: (image.data[offset + 2] ?? 0) / 255
		};
		pickerColor = color;
		pickerX = event.clientX;
		pickerY = event.clientY;
		pickerPixelX = pixelX;
		pickerPixelY = pixelY;
		pickerImage = image;
		return color;
	}

	function choosePickerColor(event: PointerEvent): void {
		const color = samplePicker(event);
		if (color) colorPreviewStore.resolvePick(color);
	}

	function pickerKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			colorPreviewStore.cancelPick();
		}
	}

	function colorHex(color: { r: number; g: number; b: number }): string {
		return `#${[color.r, color.g, color.b]
			.map((channel) =>
				Math.round(channel * 255)
					.toString(16)
					.padStart(2, '0')
			)
			.join('')}`.toUpperCase();
	}

	function commitCanvasValues(frame: number, values: CanvasAnimatedValues): boolean {
		if (!selectedItemId) return false;
		const localValues = localCanvasValuesForItem(selectedItemId, frame, values);
		const committedValues: Partial<Record<KeyframeProperty, number>> = {};
		for (const [rawProperty, value] of Object.entries(localValues)) {
			if (value === undefined) continue;
			// SAFETY: CanvasAnimatedValues contains only built-in KeyframeProperty names.
			const property = rawProperty as KeyframeProperty;
			committedValues[property] = value;
		}
		const committed = setAnimatedProperties(
			selectedItemId,
			frame,
			committedValues,
			() => autoKeyframeStore.recording
		);
		if (!committed) showToast(m.video_editor_keyframe_transition_blocked(), 'error');
		return committed;
	}

	function commitCanvasPosition(
		frame: number,
		x: number,
		y: number,
		itemId = selectedItemId
	): boolean {
		if (!itemId) return false;
		const local = localCanvasValuesForItem(itemId, frame, { x, y });
		const committed = setPositionAtFrame(itemId, frame, local.x ?? x, local.y ?? y);
		if (!committed) showToast(m.video_editor_keyframe_transition_blocked(), 'error');
		return committed;
	}

	function localCanvasValuesForItem(
		itemId: string,
		frame: number,
		values: CanvasAnimatedValues,
		parentWorldOverrides?: ReadonlyMap<string, GroupTransform>
	): CanvasAnimatedValues {
		const item = timelineStore.itemById.get(itemId);
		const hasParent = Boolean(item?.transformParent);
		const hasLayers = (item?.motionLayers?.length ?? 0) > 0;
		if (!hasParent && !hasLayers) return values;
		const context = motionContext;
		const world = resolvedTransformForItem(
			resolveAnimatedItemAt(item!, frame, context),
			canvasWidth,
			canvasHeight
		);
		const transformProperties = [
			'x',
			'y',
			'width',
			'height',
			'anchorX',
			'anchorY',
			'rotation',
			'opacity',
			'cornerRadius'
		] as const;
		for (const property of transformProperties) {
			const value = values[property];
			if (value !== undefined) world[property] = value;
		}
		let local = hasParent
			? (() => {
					const parent = item!.transformParent!.parentItemId
						? timelineStore.itemById.get(item!.transformParent!.parentItemId)
						: undefined;
					const parentWorld = item!.transformParent!.parentItemId
						? (parentWorldOverrides?.get(item!.transformParent!.parentItemId) ??
							(parent
								? resolvedTransformForItem(
										resolveAnimatedItemAt(parent, frame, context),
										canvasWidth,
										canvasHeight
									)
								: undefined))
						: undefined;
					return worldToLocalTransform(world, item!.transformParent!, parentWorld);
				})()
			: world;
		if (hasLayers) {
			local = {
				...local,
				...removeMotionAnimationLayers(local, item!.motionLayers, frame - item!.from)
			};
		}
		const result = { ...values };
		for (const property of transformProperties) {
			if (values[property] !== undefined) result[property] = local[property];
		}
		return result;
	}

	function commitGroupTransforms(
		frame: number,
		transforms: ReadonlyMap<string, GroupTransform>
	): boolean {
		if (transforms.size < 2 || groupSelectionLocked) return false;
		const planned: Array<{
			itemId: string;
			values: Partial<Record<KeyframeProperty, number>>;
			forceTextFrameScope: boolean;
			textSpans?: TimelineItem['textSpans'];
		}> = [];
		for (const [itemId, transform] of transforms) {
			if (!selectedItemIds.includes(itemId)) return false;
			const item = timelineStore.itemById.get(itemId);
			if (!item) return false;
			const resolved = resolvedTransformForItem(
				resolveAnimatedItemAt(item, frame, motionContext),
				canvasWidth,
				canvasHeight
			);
			const worldValues = changedGroupTransformValues(resolved, transform);
			if (Object.keys(worldValues).length === 0) continue;
			const local = localCanvasValuesForItem(itemId, frame, worldValues, transforms);
			const values: Partial<Record<KeyframeProperty, number>> = {};
			for (const property of GROUP_TRANSFORM_PROPERTIES) {
				const value = local[property];
				if (worldValues[property] !== undefined && value !== undefined) values[property] = value;
			}
			const scale = resolved.width > 0 ? transform.width / resolved.width : 1;
			const textScale = planGroupTextScale(item, scale);
			if (textScale) Object.assign(values, textScale.animated);
			const scaleWritesKey = Boolean(
				worldValues.width !== undefined &&
				(activeVectorKeyframes(item, 'scale') ||
					item.keyframes?.width ||
					item.keyframes?.height ||
					autoKeyframeStore.recording)
			);
			planned.push({
				itemId,
				values,
				forceTextFrameScope: scaleWritesKey,
				textSpans: textScale?.itemPatch.textSpans
			});
		}
		const committed = executeAtomicBoolean('GROUP_TRANSFORM', () => {
			for (const { itemId, values, forceTextFrameScope, textSpans } of planned) {
				if (
					!setAnimatedProperties(
						itemId,
						frame,
						values,
						(property) =>
							autoKeyframeStore.recording ||
							(forceTextFrameScope && GROUP_TEXT_ANIMATED_PROPERTY_SET.has(property))
					)
				)
					return false;
				if (textSpans) updateItemProperties(itemId, { textSpans }, 'SCALE_GROUP_TEXT_SPANS');
			}
			return true;
		});
		if (!committed) showToast(m.video_editor_keyframe_transition_blocked(), 'error');
		return committed;
	}

	const NUDGE_DELTAS = new Map<EditorShortcutId, { x: number; y: number }>([
		['NUDGE_LEFT_LARGE', { x: -10, y: 0 }],
		['NUDGE_RIGHT_LARGE', { x: 10, y: 0 }],
		['NUDGE_UP_LARGE', { x: 0, y: -10 }],
		['NUDGE_DOWN_LARGE', { x: 0, y: 10 }],
		['NUDGE_LEFT', { x: -1, y: 0 }],
		['NUDGE_RIGHT', { x: 1, y: 0 }],
		['NUDGE_UP', { x: 0, y: -1 }],
		['NUDGE_DOWN', { x: 0, y: 1 }]
	]);

	function nudgeItems(): TimelineItem[] {
		const selectedIds = new Set(selectedItemIds);
		if (selectedItemId) selectedIds.add(selectedItemId);
		const items = timelineStore.items.filter(
			(item) =>
				selectedIds.has(item.id) &&
				item.type !== 'audio' &&
				item.type !== 'adjustment' &&
				item.type !== 'controller' &&
				playhead.frame >= item.from &&
				playhead.frame < item.from + item.durationInFrames
		);
		return items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
			? []
			: items;
	}

	// Canvas-pixel nudge of the selected visual items (Shift+Arrow, x10 with Mod).
	const nudgeCommand = defineEditorCommand({
		id: 'preview.nudge',
		label: shortcutCommandLabels.NUDGE_RIGHT,
		scope: 'preview',
		shortcuts: [...NUDGE_DELTAS.keys()],
		repeat: true,
		enabled: (ctx) => {
			const target = ctx.event?.target;
			// Shift+Arrow steps ten frames unless the preview has focus.
			if (
				canvasContextDisabled ||
				!(target instanceof HTMLElement) ||
				!target.closest('[data-editor-protected="preview"]') ||
				target.closest('[data-composition-shortcuts]')
			)
				return m.video_editor_command_reason_unavailable();
			return nudgeItems().length > 0 || m.video_editor_command_reason_select_clip();
		},
		run: (ctx) => {
			const delta = ctx.shortcut ? NUDGE_DELTAS.get(ctx.shortcut) : undefined;
			const items = nudgeItems();
			if (delta && items.length > 0) nudgeSelection(items, delta);
			return { ok: true };
		}
	});
	$effect(() => editorCommands.register([nudgeCommand]));

	function nudgeSelection(items: TimelineItem[], delta: { x: number; y: number }): void {
		if (items.length === 1) {
			const transform = resolvedTransformForItem(
				resolveAnimatedItemAt(items[0]!, playhead.frame, motionContext),
				canvasWidth,
				canvasHeight
			);
			if (
				commitCanvasPosition(
					playhead.frame,
					transform.x + delta.x,
					transform.y + delta.y,
					items[0]!.id
				)
			)
				onedit();
			return;
		}
		const transforms = new Map(
			items.map((item) => [
				item.id,
				resolvedTransformForItem(
					resolveAnimatedItemAt(item, playhead.frame, motionContext),
					canvasWidth,
					canvasHeight
				)
			])
		);
		const translated = translateGroup(
			initializeGroupTransform(transforms, canvasWidth, canvasHeight),
			delta.x,
			delta.y
		);
		if (commitGroupTransforms(playhead.frame, translated)) onedit();
	}

	function createCanvasSpatialTangents(frame: number): boolean {
		const committed = selectedItemId ? createPositionSpatialTangents(selectedItemId, frame) : false;
		if (!committed) showToast(m.video_editor_keyframe_transition_blocked(), 'error');
		return committed;
	}

	function commitCanvasSpatialTangents(frame: number, spatial: SpatialBezierTangents): boolean {
		const localSpatial = localCanvasSpatialTangents(frame, spatial);
		const committed = selectedItemId
			? setPositionSpatialTangents(selectedItemId, frame, localSpatial)
			: false;
		if (!committed) showToast(m.video_editor_keyframe_transition_blocked(), 'error');
		return committed;
	}

	function localCanvasSpatialTangents(
		frame: number,
		spatial: SpatialBezierTangents
	): SpatialBezierTangents {
		if (!selectedItemId) return spatial;
		const item = timelineStore.itemById.get(selectedItemId);
		if (!item?.transformParent) return spatial;
		const context = motionContext;
		const local = resolvedTransformForItem(
			resolveAnimatedItemLocalAt(item, frame, context),
			canvasWidth,
			canvasHeight
		);
		const world = resolvedTransformForItem(
			resolveAnimatedItemAt(item, frame, context),
			canvasWidth,
			canvasHeight
		);
		const parent = item.transformParent.parentItemId
			? timelineStore.itemById.get(item.transformParent.parentItemId)
			: undefined;
		const parentWorld = parent
			? resolvedTransformForItem(
					resolveAnimatedItemAt(parent, frame, context),
					canvasWidth,
					canvasHeight
				)
			: undefined;
		const toLocalTangent = (tangent: { x: number; y: number }) => {
			const handle = worldToLocalTransform(
				{ ...world, x: world.x + tangent.x, y: world.y + tangent.y },
				item.transformParent,
				parentWorld
			);
			return { x: handle.x - local.x, y: handle.y - local.y };
		};
		return {
			...spatial,
			inTangent: toLocalTangent(spatial.inTangent),
			outTangent: toLocalTangent(spatial.outTangent)
		};
	}

	function commitCanvasText(text: string): void {
		if (!selectedItemId) return;
		setTextContent(selectedItemId, text, 'UPDATE_TEXT_ON_CANVAS');
	}

	function commitCanvasCornerPin(cornerPin: TimelineItemCornerPin): void {
		if (!selectedItemId) return;
		updateItemProperties(selectedItemId, { cornerPin }, 'UPDATE_CORNER_PIN_ON_CANVAS');
	}

	function prepareCanvasContextMenu(event: MouseEvent): void {
		if (!viewport || canvasContextDisabled) {
			canvasContextLayers = [];
			return;
		}
		const rect = viewport.getBoundingClientRect();
		const keyboardInvocation = event.button !== 2;
		const point = canvasPointFromClient(
			keyboardInvocation ? rect.left + rect.width / 2 : event.clientX,
			keyboardInvocation ? rect.top + rect.height / 2 : event.clientY,
			rect,
			canvasWidth,
			canvasHeight
		);
		canvasContextLayers = point
			? canvasLayersAtPoint(canvasLayerCandidates(), point, canvasWidth, canvasHeight)
			: [];
	}

	function openCanvasContextMenuFromKeyboard(event: KeyboardEvent): void {
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
		if (!viewport || canvasContextDisabled) return;
		event.preventDefault();
		const rect = viewport.getBoundingClientRect();
		viewport.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: rect.left + rect.width / 2,
				clientY: rect.top + rect.height / 2
			})
		);
	}

	function setCanvasContextOpen(open: boolean): void {
		canvasContextOpen = open && timelineStore.items.length > 0;
	}

	function runFrameCommand(id: string, args: Record<string, string> = {}): void {
		canvasContextOpen = false;
		void editorCommands.invoke(id, args);
	}

	function selectCanvasContextLayer(itemId: string): void {
		selectedItemId = itemId;
		selectedItemIds = [itemId];
		canvasContextOpen = false;
	}

	function resumePreviewAudio(event: PointerEvent): void {
		if (event.button === 0) resumeAudioMixer();
	}

	function deselectFromEmptyPreview(event: PointerEvent): void {
		if (event.button !== 0) return;
		const target = event.target;
		if (!(target instanceof Element)) return;
		if (
			target.closest(
				'[data-preview-item], [data-on-canvas-tools], button, input, select, textarea, [role="slider"]'
			)
		)
			return;
		selectedItemId = null;
		selectedItemIds = [];
		canvasContextOpen = false;
		ondeselect();
	}

	$effect(() => {
		void editingText;
		void selectedItemId;
		void draftTransform;
		void groupDraftTransforms;
		void draftCrop;
		void demoSession.preview;
		void timelineStore.pointerTracks;
		void draftCornerPin;
		void colorPreviewStore.effectDraft;
		if (needsStackedComposition) scheduleStackFrame();
	});
</script>

{#if demoSession.review}<ActivityReviewSheet />{/if}

<div
	class="editor-protected-surface fullscreen:p-6 [container-type:size] flex min-h-0 flex-1 overflow-auto bg-[var(--canvas-pasteboard)] p-2 sm:p-2 xl:p-3"
	data-editor-protected="preview"
	data-program-pasteboard
	role="region"
	aria-label={m.video_editor_program_monitor()}
	onpointerdowncapture={resumePreviewAudio}
	onpointerdown={deselectFromEmptyPreview}
>
	<ContextMenu.Root open={canvasContextOpen} onOpenChange={setCanvasContextOpen}>
		<ContextMenu.Trigger disabled={canvasContextDisabled}>
			{#snippet child({ props })}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -- the monitor is a composite editor surface with a keyboard context menu -->
				<div
					{...props}
					bind:this={viewport}
					class="[container-type:size] relative m-auto shrink-0 overflow-hidden rounded-sm bg-black shadow-[0_14px_42px_var(--video-editor-shadow)] ring-1 ring-white/12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(0.66_0.14_45)]"
					data-program-monitor
					tabindex="0"
					role="application"
					aria-label={m.video_editor_program_monitor()}
					oncontextmenucapture={prepareCanvasContextMenu}
					onkeydown={openCanvasContextMenuFromKeyboard}
					style={previewPlaybackSettings.zoom === -1
						? `aspect-ratio:${aspect}; width:min(100cqw, calc(100cqh * ${canvasWidth / canvasHeight})); max-width:100%; max-height:100%;`
						: `aspect-ratio:${aspect}; width:${canvasWidth * previewPlaybackSettings.zoom}px;`}
				>
					{#if demoTarget}
						<TargetOverlay
							item={demoTarget}
							width={canvasWidth}
							height={canvasHeight}
							frame={displayFrame}
						/>
					{/if}
					{#if activeItems.length === 0}
						<div
							class="flex size-full items-center justify-center"
							role="img"
							aria-label={m.video_editor_preview_empty()}
						>
							<ProtectedIcon
								icon="media-video"
								class="size-4 text-[var(--video-editor-muted)] opacity-60"
							/>
						</div>
					{:else}
						{#if isPlaying && editorSession.transportMode === 'shuttle'}
							<div class="absolute start-2 top-2 z-30">
								<ShuttleIndicator active={isPlaying} playbackRate={shuttleRate} />
							</div>
						{/if}
						{#if needsStackedComposition}
							<div class="absolute inset-0" role="img" aria-label={m.compose_preview()}>
								<canvas
									bind:this={stackCanvas}
									width={stackWidth}
									height={stackHeight}
									class="size-full object-fill"
									aria-hidden="true"
									data-stacked-preview
								></canvas>
								{#if colorPreviewStore.comparisonMode === 'split'}
									<canvas
										bind:this={compareCanvas}
										width={stackWidth}
										height={stackHeight}
										class="absolute inset-0 size-full object-fill"
										style:clip-path={`inset(0 ${100 - colorPreviewStore.splitPosition * 100}% 0 0)`}
										aria-hidden="true"
										data-color-before-preview
									></canvas>
									<!-- split divider is self-evident; before/after pills removed (state lives in the slider tooltip) -->
									<button
										onpointerdown={startSplitDrag}
										onpointermove={moveSplit}
										onkeydown={splitKeydown}
										type="button"
										role="slider"
										class="absolute top-0 z-10 h-full w-[22px] -translate-x-1/2 cursor-ew-resize focus-visible:outline-2 focus-visible:outline-white"
										style:left={`${colorPreviewStore.splitPosition * 100}%`}
										aria-label={m.video_editor_color_split_position()}
										aria-valuemin="5"
										aria-valuemax="95"
										aria-valuenow={Math.round(colorPreviewStore.splitPosition * 100)}
										aria-valuetext={formatSplitPositionText(colorPreviewStore.splitPosition)}
									>
										<span class="mx-auto block h-full w-px bg-white shadow-[0_0_0_1px_black]"
										></span>
										<span
											class="absolute top-1/2 left-1/2 size-2.5 -translate-1/2 rounded-full border border-black bg-white"
										></span>
									</button>
								{/if}
							</div>
						{/if}
						{#each mountedItems as item (item.id)}
							{@const itemMedia = mediaPool.get(item.mediaId ?? '')}
							<PreviewLayer
								{item}
								active={activeItemIds.has(item.id)}
								{displayFrame}
								url={itemMedia &&
								shouldUseAutomaticProxy(itemMedia, previewPlaybackSettings.previewQuality) &&
								proxyUrls[item.mediaId ?? '']
									? proxyUrls[item.mediaId ?? '']
									: urls[item.mediaId ?? '']}
								audioUrl={urls[item.mediaId ?? '']}
								{canvasWidth}
								{canvasHeight}
								effectiveEffects={effectiveEffects(item)}
								deferEffects={needsStackedComposition}
								previewScale={previewRenderScale}
								allowPrewarmFallback={previewPlaybackSettings.previewQuality === 'auto'}
								registersource={registerPreviewSource}
								onsourcechange={scheduleStackFrame}
								selected={item.id === selectedItemId || selectedItemIds.includes(item.id)}
								opacityMultiplier={transitionOpacity(item)}
								overrideTransform={groupDraftTransforms?.[item.id] ??
									(item.id === selectedItemId ? (draftTransform ?? undefined) : undefined)}
								overrideCrop={item.id === selectedItemId ? (draftCrop ?? undefined) : undefined}
								hideContent={item.id === selectedItemId && editingText}
								onselect={() => {
									selectedItemId = item.id;
									selectedItemIds = [item.id];
								}}
							/>
						{/each}

						{#if showTransformControls && selectedResolvedItems.length > 1 && !groupSelectionLocked}
							<GroupOnCanvasTools
								items={selectedResolvedItems}
								{canvasWidth}
								{canvasHeight}
								currentFrame={playhead.frame}
								{isPlaying}
								snappingEnabled={editorSettings.canvasSnapEnabled}
								snapItems={activeItems}
								ontransformdraft={(value) => (groupDraftTransforms = value)}
								oncommit={commitGroupTransforms}
								onselectitem={(itemId) => {
									selectedItemId = itemId;
									selectedItemIds = [itemId];
								}}
								ontogglesnapping={() =>
									editorSettings.set('canvasSnapEnabled', !editorSettings.canvasSnapEnabled)}
								{onedit}
							/>
						{:else if selectedResolved && !selectedTrackLocked && (showTransformControls || spatialEditingSelected)}
							{#if spatialEditingSelected && selectedItem}
								<SpatialEffectPointOverlay
									item={selectedResolved}
									sourceItem={selectedItem}
									{canvasWidth}
									{canvasHeight}
									currentFrame={playhead.frame}
									{onedit}
								/>
							{:else}
								<OnCanvasTools
									item={selectedResolved}
									motionSourceItem={selectedItem}
									{motionContext}
									{canvasWidth}
									{canvasHeight}
									snapItems={activeItems}
									snappingEnabled={editorSettings.canvasSnapEnabled}
									currentFrame={playhead.frame}
									{isPlaying}
									ontransformdraft={(value) => (draftTransform = value)}
									oncropdraft={(value) => (draftCrop = value)}
									oncornerpindraft={(value) => (draftCornerPin = value)}
									ontextediting={(value) => (editingText = value)}
									oncommitvalues={commitCanvasValues}
									oncommitposition={commitCanvasPosition}
									oncreatespatial={createCanvasSpatialTangents}
									oncommitspatial={commitCanvasSpatialTangents}
									oncommittext={commitCanvasText}
									oncommitcornerpin={commitCanvasCornerPin}
									onseek={setCurrentFrame}
									{onedit}
								/>
							{/if}
						{/if}
						{#if previewPlaybackSettings.safeArea}
							<SafeAreaOverlay {canvasWidth} {canvasHeight} />
						{/if}
						{#if colorPreviewStore.activePicker}
							<button
								bind:this={pickerOverlay}
								type="button"
								class="absolute inset-0 z-30 cursor-crosshair bg-transparent focus-visible:outline-2 focus-visible:outline-white"
								aria-label={m.video_editor_color_picker_instruction()}
								onpointermove={samplePicker}
								onpointerleave={() => (pickerColor = null)}
								onpointerdown={choosePickerColor}
								onkeydown={pickerKeydown}
							>
							</button>
						{/if}
						{#if previewDiagnostics.clipTimingOverlay && diagnosticClip}
							<div
								class="pointer-events-none absolute bottom-14 left-1/2 z-40 h-6 max-w-[calc(100%-1rem)] -translate-x-1/2 truncate rounded border border-white/10 bg-black/80 px-2 font-mono text-[10px] leading-6 whitespace-nowrap text-white/90"
								data-testid="preview-clip-diagnostics"
							>
								{diagnosticClip.id.slice(0, 8)} · {diagnosticClip.from}-{diagnosticClip.from +
									diagnosticClip.durationInFrames}f · {(diagnosticClip.speed ?? 1).toFixed(
									2
								)}x{diagnosticClip.isReversed
									? ` · ${m.video_editor_diagnostics_overlay_reverse()}`
									: ''}
							</div>
						{/if}
						{#if previewDiagnostics.performanceOverlay}
							<div
								class="pointer-events-none absolute bottom-8 left-1/2 z-40 h-6 max-w-[calc(100%-1rem)] -translate-x-1/2 truncate rounded border border-white/10 bg-black/80 px-2 font-mono text-[10px] leading-6 whitespace-nowrap text-white/90"
								data-testid="preview-performance-diagnostics"
							>
								{diagnosticSnapshot.samples > 0
									? `${diagnosticSnapshot.frameTimeEmaMs.toFixed(1)} ms`
									: m.common_waiting()} · {Math.round(diagnosticSnapshot.qualityScale * 100)}% · {diagnosticSnapshot.renderWidth}x{diagnosticSnapshot.renderHeight}
								· {m.video_editor_diagnostics_overlay_layers({
									count: diagnosticSnapshot.activeLayers
								})}
							</div>
						{/if}
						<EditPreviewOverlay {canvasWidth} {canvasHeight} {urls} {proxyUrls} />
					{/if}
				</div>
			{/snippet}
		</ContextMenu.Trigger>
		<ContextMenu.Content class="video-editor-theme w-64">
			{#each canvasContextLayers as candidate (candidate.item.id)}
				<ContextMenu.Item
					aria-current={candidate.item.id === selectedItemId ? 'true' : undefined}
					onclick={() => selectCanvasContextLayer(candidate.item.id)}
				>
					<span class="min-w-0 flex-1 truncate">{candidate.item.label || candidate.item.type}</span>
					<span class="max-w-24 truncate text-[10px] text-muted-foreground">
						{candidate.trackName}
					</span>
					{#if candidate.item.id === selectedItemId}
						<span class="text-[var(--video-editor-accent)]" aria-hidden="true">✓</span>
					{/if}
				</ContextMenu.Item>
			{/each}
			{#if canvasContextLayers.length > 0}
				<ContextMenu.Separator />
			{/if}
			<ContextMenu.Item onclick={() => runFrameCommand('preview.saveFrame', { format: 'png' })}>
				{m.video_editor_save_frame_png()}
			</ContextMenu.Item>
			<ContextMenu.Item onclick={() => runFrameCommand('preview.saveFrame', { format: 'jpeg' })}>
				{m.video_editor_save_frame_jpeg()}
			</ContextMenu.Item>
			<ContextMenu.Item onclick={() => runFrameCommand('preview.copyFrame')}>
				{m.video_editor_copy_frame()}
			</ContextMenu.Item>
		</ContextMenu.Content>
	</ContextMenu.Root>
	{#each activeAudioItems as item (item.id)}
		<PreviewAudioLayer {item} url={urls[item.mediaId ?? '']} duckWindows={previewDuckWindows} />
	{/each}
	{#each activeNestedMixEntries as entry (entry.itemId)}
		<PreviewMixEntryLayer {entry} url={urls[entry.mediaId]} duckWindows={previewDuckWindows} />
	{/each}
</div>

{#if colorPreviewStore.activePicker && pickerColor && pickerImage}
	<EditorColorMagnifier
		image={pickerImage}
		pixelX={pickerPixelX}
		pixelY={pickerPixelY}
		clientX={pickerX}
		clientY={pickerY}
		color={colorHex(pickerColor)}
		testId="video-editor-eyedropper-magnifier"
	/>
{/if}
