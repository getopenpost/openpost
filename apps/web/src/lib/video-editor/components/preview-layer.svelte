<!-- One frame-synced visual layer in the composited editor preview. -->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { createLogger } from '@openpost/editor-shared/workspace';
	import type {
		CropSettings,
		ItemTransform,
		TimelineItem
	} from '#lib/video-editor/project/types.ts';
	import { definitionStatus } from '#lib/video-editor/definitions/status.svelte.ts';
	import { clipProgress } from '#lib/video-editor/media/canvas-stack-compositor.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { resolvePreviewItemAt } from '#lib/video-editor/preview/fast-resolve.ts';
	import {
		acquirePooledVideo,
		releasePooledVideo,
		type PooledVideoElement
	} from '#lib/video-editor/preview/video-pool.ts';
	import {
		getShuttleMediaPlaybackRate,
		isReverseShuttleRate
	} from '#lib/video-editor/preview/shuttle.ts';
	import {
		resolveAudioOwner,
		resolveReverseShuttleAudioUrl
	} from '#lib/video-editor/preview/audio-owner.ts';
	import {
		PAUSED_AUDIO_CUE_MS,
		SeekScheduler,
		seekDriftExceeded
	} from '#lib/video-editor/preview/seek-throttle.ts';
	import {
		clearTransitionHold,
		findTransitionHold,
		synchronizePausedTransitionMedia
	} from '#lib/video-editor/preview/transition-prearm.ts';
	import {
		resolveReversePlaybackWindowPlan,
		shouldQueueReversePlaybackWindow
	} from '#lib/video-editor/preview/reverse-window.ts';
	import { previewDiagnostics } from '#lib/video-editor/preview/diagnostics.svelte.ts';
	import { calculateMediaCropLayout } from '#lib/video-editor/media/crop-layout.ts';
	import { frameToSourceSeconds } from '#lib/video-editor/media/render-plan.ts';
	import {
		audioClipFadeGainAtFrame,
		visualClipFadeOpacityAtFrame
	} from '#lib/video-editor/media/clip-fades.ts';
	import { isHdrMedia } from '#lib/video-editor/media/hdr-color-info.ts';
	import type { HdrPreviewFrameProvider } from '#lib/video-editor/media/hdr-preview-decoder.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import {
		conformReversePreview,
		reverseConformObjectUrl,
		sourceSecondsToReverseConformSeconds,
		type ReverseConformResult
	} from '#lib/video-editor/media/reverse-conform-service.ts';
	import type { GpuRenderEffect } from '#lib/video-editor/effects/gpu/compositor.ts';
	import {
		acquireSharedGpuCompositor,
		liveSharedGpuCompositor,
		releaseSharedGpuCompositor
	} from '#lib/video-editor/effects/gpu/shared-gpu-compositor.ts';
	import {
		getGpuEffectDefaultParams,
		gpuEffectMoves,
		gpuEffectsArePerPixel
	} from '#lib/video-editor/effects/gpu/registry.ts';
	import { isNonNormalBlend } from '#lib/video-editor/effects/gpu/blend-modes.ts';
	import {
		gpuPreviewScale,
		layerCanvasShare
	} from '#lib/video-editor/preview/gpu-preview-scale.ts';
	import {
		resolveScopeSampleSize,
		scopeCaptureDue,
		scopeSamples
	} from '#lib/video-editor/effects/scope-samples.svelte.ts';
	import { captureScopeSample } from '#lib/video-editor/effects/scope-sample-capture.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { selectCuesAtFrame } from '#lib/video-editor/media/render-plan.ts';
	import { captionTimelineOffset } from '#lib/video-editor/transcript/caption-source-mapping.ts';
	import { parseSubtitleCueText } from '#lib/video-editor/transcript/subtitle-cue-format.ts';
	import { karaokeStateAtFrame } from '#lib/video-editor/transcript/karaoke.ts';
	import { timerValue } from '#lib/video-editor/timers/timer.ts';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import {
		previewItemVolume,
		previewItemVolumeWithFade
	} from '#lib/video-editor/preview/playback-settings.ts';
	import {
		audioCrossfadeGainAtFrame,
		hasLinkedAudioCompanion
	} from '#lib/video-editor/audio/transition-crossfade.ts';
	import { getLinkedItems } from '#lib/video-editor/timeline/utils/linked-items.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import { requiresProcessedPreviewAudioForTimeline } from '#lib/video-editor/audio/preview-processing.ts';
	import {
		renderSubtitleCueRaster,
		renderSubtitleRaster,
		renderTextItemRaster
	} from '#lib/video-editor/media/text-raster.ts';
	import { isTextMotionActive } from '#lib/video-editor/timeline/text-motion-eval.ts';
	import { demoFrame } from '../demo/demo-frame.ts';
	import { renderShapeItemRaster } from '#lib/video-editor/shapes/render.ts';
	import {
		requestTextFonts,
		textFontRevision
	} from '#lib/video-editor/typography/text-fonts.svelte.ts';
	import type { ItemEffect } from '#lib/video-editor/effects/types.ts';
	import type { RegisterPreviewSource } from '#lib/video-editor/preview/source-provider.ts';
	import type { TimelineFrameRenderer } from '#lib/video-editor/media/render-export.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { applyCompositionControlOverrides } from '#lib/video-editor/sequences/composition-controls.ts';
	import type { LottieRenderer } from '#lib/video-editor/lottie/frame-provider.ts';
	import { mapTimelineFrameToLottieFrame } from '#lib/video-editor/lottie/frame-map.ts';
	import {
		resolveLottieRenderSpec,
		type LottieRenderSpec
	} from '#lib/video-editor/lottie/render-spec.ts';
	import { replaceTextSpanCopy } from '#lib/video-editor/typography/text-item-spans.ts';
	import {
		animatedImageCache,
		type AnimatedImageFrames
	} from '#lib/video-editor/media/animated-image-client.ts';
	import {
		animatedFrameIndexForItem,
		isAnimatedImageMedia
	} from '#lib/video-editor/media/animated-image-plan.ts';
	import { PROXY_SEEK_STALL_MS } from '#lib/video-editor/preview/scrub-proxy-fallback.ts';
	import {
		invalidateScrubFallbacks,
		requestScrubFallback,
		warmScrubProxyFallback
	} from '#lib/video-editor/preview/scrub-proxy-scheduler.ts';
	import { clonePrewarmedPreviewFrame } from '#lib/video-editor/preview/decoder-prewarm-client.ts';
	import {
		decodedPreviewAudio,
		previewAudioContext
	} from '#lib/video-editor/audio/reverse-preview-audio.ts';
	import { timelineOffsetToSourceFrame } from '#lib/video-editor/timeline/source-time-map.ts';
	import { createReverseShuttleScheduler } from '#lib/video-editor/audio/reverse-shuttle-scheduler.ts';
	import { attachAudioSourceToMixer, setMixerMaster } from '#lib/video-editor/audio/audio-mixer.ts';
	import { mixerDbToGain } from '#lib/video-editor/audio/mixer-utils.ts';

	const logger = createLogger('PreviewLayer');

	let {
		item,
		active = true,
		entryFrame,
		displayFrame,
		url,
		audioUrl,
		canvasWidth,
		canvasHeight,
		previewPixelWidth,
		previewPixelHeight,
		previewScale = 1,
		allowPrewarmFallback = true,
		opacityMultiplier = 1,
		effectiveEffects,
		deferEffects = false,
		registersource,
		onsourcechange,
		overrideTransform,
		overrideCrop,
		overrideText,
		hideContent = false,
		selected = false,
		onselect
	}: {
		item: TimelineItem;
		active?: boolean;
		entryFrame?: number;
		displayFrame?: number;
		url?: string | null;
		audioUrl?: string | null;
		canvasWidth: number;
		canvasHeight: number;
		previewPixelWidth?: number;
		previewPixelHeight?: number;
		previewScale?: number;
		allowPrewarmFallback?: boolean;
		opacityMultiplier?: number;
		effectiveEffects?: ItemEffect[];
		deferEffects?: boolean;
		registersource?: RegisterPreviewSource;
		onsourcechange?: () => void;
		overrideTransform?: ItemTransform;
		overrideCrop?: CropSettings;
		overrideText?: string;
		hideContent?: boolean;
		selected?: boolean;
		onselect: () => void;
	} = $props();
	let videoHost = $state<HTMLDivElement | null>(null);
	let activePooled = $state.raw<PooledVideoElement | null>(null);
	let mediaElement = $state<HTMLVideoElement | null>(null);
	let proxyAudioElement = $state<HTMLAudioElement | null>(null);
	let videoMixerGain = $state.raw<GainNode | null>(null);
	let proxyMixerGain = $state.raw<GainNode | null>(null);
	let shuttleScheduler: ReturnType<typeof createReverseShuttleScheduler> | null = null;
	let shuttleGainNode: GainNode | null = null;
	let detachShuttle: (() => void) | null = null;
	let syncVideoFrame = $state.raw<(() => void) | null>(null);
	let videoRevision = $state(0);
	let hdrCanvas = $state<HTMLCanvasElement | null>(null);
	let hdrRevision = $state(0);
	let hdrProvider = $state.raw<HdrPreviewFrameProvider | null>(null);
	let proxyFallbackCanvas = $state<HTMLCanvasElement | null>(null);
	let proxyFallbackVisible = $state(false);
	let proxyFallbackKind = $state<'initial' | 'seek' | null>(null);
	let proxyFallbackRevision = $state(0);
	let proxyFallbackGeneration = 0;
	let proxyFallbackTimer: ReturnType<typeof setTimeout> | null = null;
	let proxyFallbackTarget = 0;
	let reverseConform = $state.raw<ReverseConformResult | null>(null);
	let reverseConformUrl = $state<string | null>(null);
	let imageElement = $state<HTMLImageElement | null>(null);
	let decodedImageElement = $state<HTMLImageElement | null>(null);
	let animatedCanvas = $state<HTMLCanvasElement | null>(null);
	const isAnimatedImageItem = $derived(
		item.type === 'image' && isAnimatedImageMedia(mediaPool.get(item.mediaId ?? ''))
	);
	let animatedFrames = $state.raw<AnimatedImageFrames | null>(null);
	let animatedRevision = $state(0);
	let rasterCanvas = $state<HTMLCanvasElement | null>(null);
	let gpuCanvas = $state<HTMLCanvasElement | null>(null);
	let compositionCanvas = $state<HTMLCanvasElement | null>(null);
	const nestedCompositionId = $derived(
		item.type === 'composition' ? item.compositionId : undefined
	);
	const nestedControlOverrides = $derived(item.compositionControlOverrides);
	let lottieCanvas = $state<HTMLCanvasElement | null>(null);
	let lottieRenderer = $state.raw<LottieRenderer | null>(null);
	let lottieBytes = $state.raw<Uint8Array | null>(null);
	let lottieSpec = $state.raw<LottieRenderSpec | null>(null);
	let lottieReadyRevision = $state(0);
	let lottieRevision = $state(0);
	let sharedGpu = $state.raw<ReturnType<typeof acquireSharedGpuCompositor>>(null);
	let rasterRevision = $state(0);
	let compositionRevision = $state(0);
	interface NestedCompositionController {
		render(frame: number): void;
		applyItems(items: TimelineItem[]): void;
	}
	let compositionController = $state.raw<NestedCompositionController | null>(null);
	let lastRasterCanvas: HTMLCanvasElement | null = null;
	let lastRasterKey = '';
	let lastRasterResolved: TimelineItem | null = null;
	let lastRasterSubtitle: typeof activeSubtitle = undefined;
	let lastRasterWidth = 0;
	let lastRasterHeight = 0;
	let lastRasterFontRev = -1;
	let lastRasterFrameToken: string | number = '';
	let lastScopeAt = Number.NEGATIVE_INFINITY;
	const scopeSampleRequested = $derived(colorPreviewStore.scopeSampleItemId === item.id);
	$effect(() => {
		if (!scopeSampleRequested) lastScopeAt = Number.NEGATIVE_INFINITY;
	});
	const visualFrame = $derived(
		active
			? (displayFrame ?? playhead.frame)
			: Math.max(
					entryFrame ?? item.from,
					Math.min(item.from + item.durationInFrames - 1, displayFrame ?? playhead.frame)
				)
	);
	const nestedSourceFrame = $derived.by(() => {
		const composition = nestedCompositionId
			? sequenceStore.compositionById.get(nestedCompositionId)
			: undefined;
		if (!composition) return null;
		return Math.max(
			0,
			Math.floor(
				frameToSourceSeconds(item, visualFrame, editorSession.fps) *
					(item.sourceFps ?? composition.fps)
			)
		);
	});

	const isAnimatedItem = $derived(
		Boolean(
			item.keyframes ||
			item.vectorKeyframes ||
			item.motionLayers?.length ||
			item.transformParent ||
			item.callout
		)
	);
	const baseResolved = $derived(
		isAnimatedItem
			? resolvePreviewItemAt(item, visualFrame, {
					fps: timelineStore.fps,
					frameWidth: canvasWidth,
					frameHeight: canvasHeight,
					itemById: timelineStore.itemById,
					items: timelineStore.items
				})
			: item
	);
	const resolved = $derived.by(() => {
		const withDemo = item.callout
			? demoFrame(baseResolved, {
					width: canvasWidth,
					height: canvasHeight,
					fps: timelineStore.fps,
					frame: visualFrame,
					items: timelineStore.items,
					resolve: (i) =>
						resolvePreviewItemAt(i, visualFrame, {
							fps: timelineStore.fps,
							frameWidth: canvasWidth,
							frameHeight: canvasHeight,
							itemById: timelineStore.itemById,
							items: timelineStore.items
						})
				})
			: baseResolved;
		if (overrideCrop === undefined && overrideText === undefined) return withDemo;
		return {
			...withDemo,
			crop: overrideCrop ?? withDemo.crop,
			text: overrideText ?? withDemo.text,
			textSpans:
				overrideText !== undefined && withDemo.textSpans
					? replaceTextSpanCopy(withDemo.textSpans, overrideText)
					: withDemo.textSpans
		};
	});
	const transform = $derived(overrideTransform ?? resolved.transform ?? {});
	const renderEffects = $derived(effectiveEffects ?? resolved.effects ?? []);
	const gpuEffects = $derived.by<GpuRenderEffect[]>(() => {
		void definitionStatus.revision;
		return renderEffects.flatMap((effect) =>
			effect.enabled
				? [
						{
							effectId: effect.effectId,
							params: {
								...getGpuEffectDefaultParams(effect.effectId),
								...effect.params
							}
						}
					]
				: []
		);
	});
	const needsGpu = $derived(
		active &&
			['video', 'image', 'lottie', 'text', 'subtitle', 'shape'].includes(item.type) &&
			!deferEffects &&
			(gpuEffects.length > 0 || isNonNormalBlend(item.blendMode))
	);
	const hasTimeVaryingGpuEffect = $derived(
		gpuEffects.some((effect) => gpuEffectMoves(effect.effectId, effect.params))
	);
	const layerShareX = $derived(layerCanvasShare(transform.width, canvasWidth, transform.scaleX));
	const layerShareY = $derived(layerCanvasShare(transform.height, canvasHeight, transform.scaleY));
	const hasVisualFades = $derived(
		(item.fadeIn ?? 0) > 0 || (item.fadeOut ?? 0) > 0 || Boolean(item.videoFadeOffsets)
	);
	const hasAudioFades = $derived(
		(item.audioFadeIn ?? 0) > 0 || (item.audioFadeOut ?? 0) > 0 || Boolean(item.audioFadeOffsets)
	);
	const resolvedCropLayout = $derived.by(() => {
		const width = Math.max(1, transform.width ?? canvasWidth);
		const height = Math.max(1, transform.height ?? canvasHeight);
		const crop = resolved.crop;
		if (!crop?.refit) return null;
		const media = resolved.mediaId ? mediaPool.get(resolved.mediaId) : undefined;
		const sourceWidth = Math.max(
			1,
			resolved.sourceWidth ??
				media?.width ??
				(decodedImageElement?.naturalWidth || undefined) ??
				(mediaElement?.videoWidth || undefined) ??
				width
		);
		const sourceHeight = Math.max(
			1,
			resolved.sourceHeight ??
				media?.height ??
				(decodedImageElement?.naturalHeight || undefined) ??
				(mediaElement?.videoHeight || undefined) ??
				height
		);
		return {
			width,
			height,
			layout: calculateMediaCropLayout(sourceWidth, sourceHeight, width, height, crop, 'fill')
		};
	});
	const layerStyle = $derived.by(() => {
		const width = transform.width ?? canvasWidth;
		const height = transform.height ?? canvasHeight;
		const anchorX = transform.anchorX ?? width / 2;
		const anchorY = transform.anchorY ?? height / 2;
		const crop = resolved.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
		const fadeOpacity = hasVisualFades
			? visualClipFadeOpacityAtFrame(resolved, visualFrame, timelineStore.fps)
			: 1;
		const radiusCss = `${(Math.max(0, transform.cornerRadius ?? 0) / canvasWidth) * 100}cqw`;
		let clipCss = '';
		if (resolvedCropLayout) {
			const { viewportRect } = resolvedCropLayout.layout;
			const top = Math.max(0, viewportRect.y / resolvedCropLayout.height) * 100;
			const left = Math.max(0, viewportRect.x / resolvedCropLayout.width) * 100;
			const right =
				Math.max(0, 1 - (viewportRect.x + viewportRect.width) / resolvedCropLayout.width) * 100;
			const bottom =
				Math.max(0, 1 - (viewportRect.y + viewportRect.height) / resolvedCropLayout.height) * 100;
			if (top > 0.05 || right > 0.05 || bottom > 0.05 || left > 0.05) {
				clipCss = `clip-path:inset(${top}% ${right}% ${bottom}% ${left}% round ${radiusCss})`;
			}
		} else if (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0) {
			clipCss = `clip-path:inset(${Math.max(0, crop.top) * 100}% ${Math.max(0, crop.right) * 100}% ${Math.max(0, crop.bottom) * 100}% ${Math.max(0, crop.left) * 100}%)`;
		}
		return [
			`left:${50 + ((transform.x ?? 0) / canvasWidth) * 100}%`,
			`top:${50 + ((transform.y ?? 0) / canvasHeight) * 100}%`,
			`width:${(width / canvasWidth) * 100}%`,
			`height:${(height / canvasHeight) * 100}%`,
			`transform:translate(${(-anchorX / width) * 100}%,${(-anchorY / height) * 100}%) rotate(${transform.rotation ?? 0}deg) scaleX(${(transform.flipHorizontal ? -1 : 1) * (transform.scaleX ?? 1)}) scaleY(${(transform.flipVertical ? -1 : 1) * (transform.scaleY ?? 1)})`,
			`transform-origin:${(anchorX / width) * 100}% ${(anchorY / height) * 100}%`,
			`opacity:${
				deferEffects
					? 0
					: Math.max(0, Math.min(1, (transform.opacity ?? 1) * opacityMultiplier * fadeOpacity))
			}`,
			`border-radius:${radiusCss}`,
			clipCss
		]
			.filter(Boolean)
			.join(';');
	});
	const mediaCropStyle = $derived.by(() => {
		if (!resolvedCropLayout) return 'left:0;top:0;width:100%;height:100%';
		const { mediaRect } = resolvedCropLayout.layout;
		return `left:${(mediaRect.x / resolvedCropLayout.width) * 100}%;top:${(mediaRect.y / resolvedCropLayout.height) * 100}%;width:${(mediaRect.width / resolvedCropLayout.width) * 100}%;height:${(mediaRect.height / resolvedCropLayout.height) * 100}%`;
	});
	const activeSubtitle = $derived(
		resolved.type === 'subtitle'
			? selectCuesAtFrame(resolved.cues ?? [], visualFrame - captionTimelineOffset(resolved))[0]
			: undefined
	);
	const hasAudioTransition = $derived(
		item.type === 'video' &&
			transitionsStore.list.some(
				(transition) => transition.fromItemId === item.id || transition.toItemId === item.id
			)
	);
	const basePreviewVolume = $derived(
		previewItemVolume(
			resolved,
			timelineStore.tracks,
			previewPlaybackSettings.volume,
			previewPlaybackSettings.muted ||
				(resolved.linkedGroupId !== undefined &&
					hasLinkedAudioCompanion(resolved, getLinkedItems(timelineStore.items, resolved.id)))
		)
	);
	const crossfadeGain = $derived(
		hasAudioTransition
			? audioCrossfadeGainAtFrame(
					resolved,
					playhead.frame,
					transitionsStore.list,
					timelineStore.itemById
				)
			: 1
	);
	const clipFadeGain = $derived(
		hasAudioFades && item.type === 'video'
			? audioClipFadeGainAtFrame(resolved, playhead.frame, timelineStore.fps)
			: 1
	);
	const previewVolume = $derived(
		active ? previewItemVolumeWithFade(basePreviewVolume, crossfadeGain, clipFadeGain) : 0
	);
	const fallbackMasterGain = $derived(
		timelineStore.masterMuted ? 0 : mixerDbToGain(timelineStore.masterVolumeDb)
	);
	const previewMediaUrl = $derived(
		item.type === 'video' && item.isReversed && reverseConformUrl ? reverseConformUrl : url
	);
	const usesSeparateProxyAudio = $derived(
		item.type === 'video' &&
			!item.isReversed &&
			Boolean(previewMediaUrl && audioUrl && previewMediaUrl !== audioUrl)
	);
	const isHdrVideoItem = $derived(
		item.type === 'video' &&
			!usesSeparateProxyAudio &&
			isHdrMedia(mediaPool.get(item.mediaId ?? ''))
	);
	const usesProcessedAudio = $derived(
		item.type === 'video' &&
			requiresProcessedPreviewAudioForTimeline(item, timelineStore.tracks, timelineStore.busAudioEq)
	);

	const transportRate = $derived(editorSession.playbackRate);
	const isShuttleReverse = $derived(isReverseShuttleRate(transportRate) && editorSession.isPlaying);

	$effect(() => {
		const transportRate = editorSession.playbackRate;
		const isPlaying = editorSession.isPlaying;
		const audioOwner = resolveAudioOwner({
			item,
			tracks: timelineStore.tracks,
			allItems: timelineStore.items,
			mediaEntry: item.mediaId ? mediaPool.entry(item.mediaId) : null,
			usesSeparateProxyAudio,
			usesProcessedAudio
		});
		const ownsShuttleAudio = audioOwner === 'embedded' || audioOwner === 'separateProxy';
		const sourceUrl =
			audioOwner === 'separateProxy'
				? audioUrl
				: resolveReverseShuttleAudioUrl(item, url, audioUrl);
		if (
			!active ||
			!isPlaying ||
			!isReverseShuttleRate(transportRate) ||
			!ownsShuttleAudio ||
			!sourceUrl
		) {
			shuttleScheduler?.dispose();
			shuttleScheduler = null;
			if (shuttleGainNode) {
				shuttleGainNode.disconnect();
				detachShuttle?.();
				shuttleGainNode = null;
				detachShuttle = null;
			}
			return;
		}
		let stale = false;
		void decodedPreviewAudio(sourceUrl, mediaPool.get(item.mediaId ?? '')?.audioCodec)
			.then((buffer) => {
				if (stale || !buffer) return;
				const context = previewAudioContext();
				const gain = context.createGain();
				gain.gain.value = previewVolume;
				const detach = attachAudioSourceToMixer(gain, `shuttle-video:${item.id}`);
				shuttleGainNode = gain;
				detachShuttle = detach;
				const scheduler = createReverseShuttleScheduler({
					context,
					buffer,
					bufferStartSeconds: 0,
					getSourceTimeAtOffset: (offset) =>
						timelineOffsetToSourceFrame(
							item,
							playhead.frame - item.from + offset * editorSession.playbackRate * editorSession.fps,
							editorSession.fps
						) / (item.sourceFps && item.sourceFps > 0 ? item.sourceFps : editorSession.fps),
					getTransportRate: () => editorSession.playbackRate,
					getGain: () => 1,
					destination: gain
				});
				shuttleScheduler = scheduler;
				scheduler.start();
			})
			.catch(() => undefined);
		return () => {
			stale = true;
			shuttleScheduler?.dispose();
			shuttleScheduler = null;
			if (shuttleGainNode) {
				shuttleGainNode.disconnect();
				detachShuttle?.();
				shuttleGainNode = null;
				detachShuttle = null;
			}
		};
	});

	$effect(() => {
		setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
	});

	$effect(() => {
		if (shuttleGainNode) shuttleGainNode.gain.value = previewVolume;
		const video = mediaElement;
		if (videoMixerGain) {
			const gain = usesSeparateProxyAudio || usesProcessedAudio ? 0 : previewVolume;
			if (video) video.volume = gain > 0 ? 1 : 0;
			videoMixerGain.gain.value = gain;
		} else if (video) {
			video.volume = Math.min(
				1,
				(usesSeparateProxyAudio || usesProcessedAudio ? 0 : previewVolume) * fallbackMasterGain
			);
		}
		const proxy = proxyAudioElement;
		if (proxyMixerGain) {
			const gain = usesProcessedAudio ? 0 : previewVolume;
			if (proxy) proxy.volume = gain > 0 ? 1 : 0;
			proxyMixerGain.gain.value = gain;
		} else if (proxy) {
			proxy.volume = Math.min(1, (usesProcessedAudio ? 0 : previewVolume) * fallbackMasterGain);
		}
	});

	// An edit publishes a new item object. Only a different clip or file may swap the element,
	// or every edit during playback would pause the picture and its sound.
	const isVideoItem = $derived(item.type === 'video');
	const itemId = $derived(item.id);
	$effect(() => {
		const host = videoHost;
		const src = previewMediaUrl;
		if (!isVideoItem || !host || !src) {
			mediaElement = null;
			activePooled = null;
			videoMixerGain = null;
			return;
		}
		const initialTarget = untrack(() => frameToSourceSeconds(item, visualFrame, editorSession.fps));
		const pooled = acquirePooledVideo(src, initialTarget);
		const video = pooled.video;
		host.replaceChildren(video);
		const onSettled = () => handleVideoSettled();
		video.addEventListener('loadeddata', onSettled);
		video.addEventListener('seeked', onSettled);
		let detach: (() => void) | null = null;
		if (pooled.mixerGain) {
			const gain = untrack(() =>
				usesSeparateProxyAudio || usesProcessedAudio ? 0 : previewVolume
			);
			pooled.mixerGain.gain.value = gain;
			video.volume = gain > 0 ? 1 : 0;
			detach = attachAudioSourceToMixer(pooled.mixerGain, `video:${itemId}`);
		}
		activePooled = pooled;
		mediaElement = video;
		videoMixerGain = pooled.mixerGain;
		if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
			videoRevision = untrack(() => videoRevision) + 1;
			onsourcechange?.();
		}
		return () => {
			video.removeEventListener('loadeddata', onSettled);
			video.removeEventListener('seeked', onSettled);
			detach?.();
			releasePooledVideo(pooled);
			if (activePooled === pooled) activePooled = null;
			if (mediaElement === video) mediaElement = null;
			if (videoMixerGain === pooled.mixerGain) videoMixerGain = null;
		};
	});

	$effect(() => {
		const video = mediaElement;
		if (!video) return;
		if (usesSeparateProxyAudio) video.dataset.proxyPreview = 'true';
		else delete video.dataset.proxyPreview;
	});

	$effect(() => {
		const proxy = proxyAudioElement;
		if (!proxy) return;
		let source: MediaElementAudioSourceNode | null = null;
		let gain: GainNode | null = null;
		let detach: (() => void) | null = null;
		try {
			const context = previewAudioContext();
			source = context.createMediaElementSource(proxy);
			gain = context.createGain();
			gain.gain.value = untrack(() => (usesProcessedAudio ? 0 : previewVolume));
			proxy.volume = gain.gain.value > 0 ? 1 : 0;
			source.connect(gain);
			detach = attachAudioSourceToMixer(gain, `proxy:${item.id}`);
			proxyMixerGain = gain;
		} catch {
			proxyMixerGain = null;
		}
		return () => {
			detach?.();
			source?.disconnect();
			gain?.disconnect();
			if (proxyMixerGain === gain) proxyMixerGain = null;
		};
	});

	$effect(() => {
		const mediaId = item.mediaId;
		if (item.type !== 'video' || !item.isReversed || !mediaId) {
			reverseConform = null;
			reverseConformUrl = null;
			return;
		}
		const media = mediaPool.get(mediaId);
		if (!media) return;
		let stale = false;
		void conformReversePreview(media)
			.then((result) => {
				if (stale) return;
				reverseConform = result;
				reverseConformUrl = reverseConformObjectUrl(result, mediaId);
			})
			.catch(() => undefined);
		return () => {
			stale = true;
		};
	});

	function clearProxySeekFallback(): void {
		proxyFallbackGeneration += 1;
		if (proxyFallbackTimer !== null) clearTimeout(proxyFallbackTimer);
		proxyFallbackTimer = null;
		if (!proxyFallbackVisible) return;
		proxyFallbackVisible = false;
		proxyFallbackKind = null;
		proxyFallbackRevision += 1;
		onsourcechange?.();
	}

	async function cachedSeekFallback(timestampSeconds: number): Promise<ImageBitmap | null> {
		if (!item.mediaId) return null;
		const prewarmed = allowPrewarmFallback
			? await clonePrewarmedPreviewFrame(
					item.mediaId,
					timestampSeconds,
					Math.max(1 / Math.max(1, item.sourceFps ?? editorSession.fps), 1 / 120)
				)
			: null;
		if (prewarmed) return prewarmed;
		if (!usesSeparateProxyAudio) return null;
		return requestScrubFallback(item.mediaId, timestampSeconds);
	}

	function presentSeekFallback(
		bitmap: ImageBitmap,
		generation: number,
		isStillPending: () => boolean,
		kind: 'initial' | 'seek'
	): void {
		if (generation !== proxyFallbackGeneration || !isStillPending()) {
			bitmap.close();
			return;
		}
		const canvas = proxyFallbackCanvas;
		if (!canvas) {
			bitmap.close();
			return;
		}
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const context = canvas.getContext('2d');
		context?.drawImage(bitmap, 0, 0);
		bitmap.close();
		if (!context) return;
		proxyFallbackVisible = true;
		proxyFallbackKind = kind;
		proxyFallbackRevision += 1;
		onsourcechange?.();
	}

	function scheduleSeekFallback(timestampSeconds: number): void {
		if (editorSession.isPlaying || !item.mediaId) return;
		proxyFallbackTarget = timestampSeconds;
		// Keep the stall timer running across a continuous drag; restarting it
		// per move would never show the fallback while the decoder is behind.
		if (proxyFallbackTimer !== null) return;
		warmScrubProxyFallback();
		invalidateScrubFallbacks(item.mediaId);
		const generation = ++proxyFallbackGeneration;
		proxyFallbackTimer = setTimeout(() => {
			proxyFallbackTimer = null;
			if (generation !== proxyFallbackGeneration || !mediaElement?.seeking) return;
			void cachedSeekFallback(proxyFallbackTarget)
				.then((bitmap) => {
					if (bitmap)
						presentSeekFallback(bitmap, generation, () => mediaElement?.seeking === true, 'seek');
				})
				.catch(() => undefined);
		}, PROXY_SEEK_STALL_MS);
	}

	$effect(() => {
		const video = mediaElement;
		const frame = visualFrame;
		const boundaryFallbackEnd = item.from + Math.ceil(editorSession.fps / 4);
		if (
			video &&
			frame > boundaryFallbackEnd &&
			video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA &&
			proxyFallbackVisible &&
			proxyFallbackKind === 'initial'
		) {
			clearProxySeekFallback();
			return;
		}
		if (
			resolved.type !== 'video' ||
			!video ||
			!item.mediaId ||
			!allowPrewarmFallback ||
			video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ||
			frame < item.from ||
			frame > boundaryFallbackEnd
		)
			return;
		const generation = ++proxyFallbackGeneration;
		const timestampSeconds = frameToSourceSeconds(item, frame, editorSession.fps);
		void clonePrewarmedPreviewFrame(
			item.mediaId,
			timestampSeconds,
			Math.max(1 / Math.max(1, item.sourceFps ?? editorSession.fps), 1 / 120)
		)
			.then((bitmap) => {
				if (bitmap)
					presentSeekFallback(
						bitmap,
						generation,
						() => video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA,
						'initial'
					);
			})
			.catch(() => undefined);
	});

	function handleVideoSettled(): void {
		clearProxySeekFallback();
		videoRevision += 1;
		onsourcechange?.();
	}

	onDestroy(() => {
		clearProxySeekFallback();
		if (proxyAudioElement) {
			proxyAudioElement.pause();
			proxyAudioElement.removeAttribute('src');
			proxyAudioElement.load();
		}
	});

	function paintRaster(canvas: HTMLCanvasElement): void {
		if (!['text', 'subtitle', 'shape'].includes(resolved.type)) return;
		const width = Math.max(
			1,
			Math.round(resolved.textLayoutSize?.width ?? transform.width ?? canvasWidth)
		);
		const height = Math.max(
			1,
			Math.round(resolved.textLayoutSize?.height ?? transform.height ?? canvasHeight)
		);
		const fontRev = resolved.type !== 'shape' ? textFontRevision() : 0;
		let frameToken: string | number = 0;
		if (resolved.type === 'subtitle') {
			if (resolved.captionHighlightMode === 'karaoke' && activeSubtitle?.words?.length) {
				const parsed = parseSubtitleCueText(activeSubtitle.text);
				const state = karaokeStateAtFrame(
					resolved,
					activeSubtitle,
					parsed.plainText,
					visualFrame - captionTimelineOffset(resolved)
				);
				frameToken = state ? state.activeIndex : -1;
			}
		} else if (resolved.type === 'text') {
			if (
				resolved.callout ||
				(resolved.textMotion &&
					isTextMotionActive(
						resolved.textMotion,
						visualFrame - resolved.from,
						resolved.durationInFrames
					))
			) {
				frameToken = `frame ${visualFrame}`;
			} else if (resolved.timer) {
				frameToken =
					resolved.timer.style === 'numbers'
						? timerValue(
								resolved.timer,
								visualFrame - resolved.from,
								resolved.durationInFrames,
								timelineStore.fps
							).text
						: visualFrame;
			}
		}
		const sameStaticInputs =
			canvas === lastRasterCanvas &&
			resolved === lastRasterResolved &&
			activeSubtitle === lastRasterSubtitle &&
			width === lastRasterWidth &&
			height === lastRasterHeight &&
			fontRev === lastRasterFontRev;
		if (sameStaticInputs && frameToken === lastRasterFrameToken) {
			return;
		}
		if (resolved.type !== 'shape' && !sameStaticInputs) requestTextFonts(resolved);
		let rasterKey = '';
		if (!sameStaticInputs) {
			rasterKey = JSON.stringify([
				fontRev,
				resolved.type,
				resolved.text,
				resolved.textSpans,
				resolved.textLayoutSize,
				resolved.timer,
				resolved.spanLayout,
				resolved.label,
				activeSubtitle?.text,
				width,
				height,
				resolved.fontFamily,
				resolved.fontAssetId,
				resolved.fontSize,
				resolved.fontWeight,
				resolved.fontStyle,
				resolved.underline,
				resolved.color,
				resolved.backgroundColor,
				resolved.backgroundFit,
				resolved.textAlign,
				resolved.verticalAlign,
				resolved.lineHeight,
				resolved.letterSpacing,
				resolved.textShadow,
				resolved.strokeWidth,
				resolved.strokeColor,
				resolved.paddingX,
				resolved.paddingY,
				resolved.borderRadius,
				resolved.textStylePresetId,
				resolved.textStyleScale,
				resolved.textMotion,
				resolved.subtitleStyleScale,
				resolved.captionHighlightMode,
				resolved.karaokeActiveColor,
				resolved.karaokeActiveBackground,
				activeSubtitle?.id,
				activeSubtitle?.words?.length,
				frameToken,
				resolved.callout,
				resolved.shapeType,
				resolved.fillColor,
				resolved.fillEnabled,
				resolved.fillType,
				resolved.gradientStartColor,
				resolved.gradientEndColor,
				resolved.gradientAngle,
				resolved.strokeEnabled,
				resolved.strokeColor,
				resolved.strokeWidth,
				resolved.strokeLineCap,
				resolved.strokeLineJoin,
				resolved.strokeMiterLimit,
				resolved.shapeCornerRadius,
				resolved.shapeDirection,
				resolved.shapePoints,
				resolved.shapeInnerRadius,
				resolved.pathVertices,
				resolved.pathClosed,
				resolved.isMask
			]);
			if (canvas === lastRasterCanvas && rasterKey === lastRasterKey) {
				lastRasterResolved = resolved;
				lastRasterSubtitle = activeSubtitle;
				lastRasterWidth = width;
				lastRasterHeight = height;
				lastRasterFontRev = fontRev;
				lastRasterFrameToken = frameToken;
				return;
			}
		}
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) return;
		if (resolved.type === 'shape') {
			renderShapeItemRaster(context, resolved, width, height);
		} else if (resolved.type === 'text') {
			renderTextItemRaster(context, resolved, width, height, {
				absoluteFrame: visualFrame,
				fps: timelineStore.fps
			});
		} else if (activeSubtitle) {
			// Karaoke highlight requires the exact cue words and the absolute frame; the shared
			// helper falls back to normal rendering when karaoke is disabled or timings are unusable.
			if (resolved.captionHighlightMode === 'karaoke' && activeSubtitle.words?.length) {
				renderSubtitleCueRaster(
					context,
					activeSubtitle,
					resolved,
					width,
					height,
					visualFrame - captionTimelineOffset(resolved)
				);
			} else {
				renderSubtitleRaster(context, activeSubtitle.text, resolved, width, height);
			}
		} else {
			context.clearRect(0, 0, width, height);
		}
		lastRasterCanvas = canvas;
		lastRasterKey = rasterKey;
		lastRasterResolved = resolved;
		lastRasterSubtitle = activeSubtitle;
		lastRasterWidth = width;
		lastRasterHeight = height;
		lastRasterFontRev = fontRev;
		lastRasterFrameToken = frameToken;
		rasterRevision = untrack(() => rasterRevision) + 1;
		onsourcechange?.();
	}

	$effect(() => {
		const canvas = rasterCanvas;
		if (canvas) paintRaster(canvas);
	});

	$effect(() => {
		const pooled = activePooled;
		const video = mediaElement;
		if (!video || !pooled || item.type !== 'video') return;
		// Playback drift correction coalesces seeks; paused seeks (scrub, skim,
		// stepping) keep one seek in flight on the pooled element so cuts hand
		// off cleanly without aborting an in-flight decode.
		const videoScheduler = new SeekScheduler((target) => {
			video.currentTime = target;
		});
		const scrubber = pooled.scrubber;
		const audio = usesSeparateProxyAudio && !usesProcessedAudio ? proxyAudioElement : null;
		if (usesProcessedAudio && proxyAudioElement && !proxyAudioElement.paused)
			proxyAudioElement.pause();
		const audioScheduler = audio
			? new SeekScheduler((target) => {
					audio.currentTime = target;
				})
			: null;
		// Prepared reverse decode window for this lane; null outside fast reverse.
		let reversePrepared: {
			lowFrame: number;
			highFrame: number;
			refillFrame: number;
		} | null = null;
		let playStartedAt = Number.NEGATIVE_INFINITY;
		let audioCueTimer: ReturnType<typeof setTimeout> | undefined;
		const sync = () => {
			const frame = untrack(() => visualFrame);
			const isActive = untrack(() => active);
			const speed = item.speed ?? 1;
			const originalSourceTime = frameToSourceSeconds(item, frame, editorSession.fps);
			const conform = reverseConform;
			const sourceTime =
				item.isReversed && conform
					? sourceSecondsToReverseConformSeconds(conform, originalSourceTime)
					: originalSourceTime;
			const transportRate = editorSession.playbackRate;
			const combinedRate = getShuttleMediaPlaybackRate(speed, Math.abs(transportRate));
			const baseDriftThreshold = 0.08 / Math.max(0.1, combinedRate);
			const shuttleReverse = isReverseShuttleRate(transportRate) && editorSession.isPlaying;
			// Paused transition hold: keep the participant's decoded frame instead
			// of cold-seeking on every scrub tick (see transition-prearm.ts).
			const transitionHold =
				!editorSession.isPlaying && transitionsStore.list.length > 0
					? findTransitionHold({
							itemId: item.id,
							frame,
							transitions: transitionsStore.list,
							itemById: timelineStore.itemById
						})
					: null;
			let holdVideo = false;
			if (transitionHold) {
				synchronizePausedTransitionMedia(video, sourceTime);
				holdVideo = true;
			} else if (video.dataset.transitionHold) {
				clearTransitionHold(video);
			}
			// Fast reverse: only request frames the clock can plausibly present;
			// intermediate authored frames stay on the held decode (reverse-window.ts).
			let skipReverseSeek = false;
			if (shuttleReverse && Math.abs(transportRate) > 1 && !item.isReversed) {
				const plan = resolveReversePlaybackWindowPlan({
					targetFrame: frame,
					fps: editorSession.fps,
					playbackRate: transportRate
				});
				if (
					shouldQueueReversePlaybackWindow({
						targetFrame: frame,
						preparedLowFrame: reversePrepared?.lowFrame ?? null,
						preparedHighFrame: reversePrepared?.highFrame ?? null,
						refillFrame: reversePrepared?.refillFrame ?? null,
						requestInFlight: false
					})
				) {
					reversePrepared = {
						lowFrame: plan.lowFrame,
						highFrame: plan.highFrame,
						refillFrame: plan.refillFrame
					};
				} else {
					skipReverseSeek = true;
					previewDiagnostics.recordReverseWindowSkip();
				}
			} else {
				reversePrepared = null;
			}
			const activelyPlaying = isActive && editorSession.isPlaying && !shuttleReverse;
			if (activelyPlaying) scrubber.cancel();
			if (!holdVideo && !skipReverseSeek) {
				const drift = Math.abs(video.currentTime - sourceTime);
				if (activelyPlaying) {
					// Give a freshly started video element brief startup grace and never
					// abort an in-flight seek unless the playhead jumped far away.
					const startupGrace = performance.now() - playStartedAt < 220;
					const effectiveThreshold = startupGrace
						? Math.max(0.24, baseDriftThreshold)
						: baseDriftThreshold;
					const drifted = seekDriftExceeded(video.currentTime, sourceTime, effectiveThreshold);
					if (drifted && (!video.seeking || drift > 1.5)) {
						if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
							videoScheduler.request(sourceTime);
						} else {
							scrubber.seek(sourceTime);
						}
					}
				} else {
					// Paused, scrubbing, reverse shuttle, or pre-mounted upcoming cut:
					// use single-flight scrubber so seeks queue cleanly without abort storms.
					const tol = isActive ? baseDriftThreshold : 0.04;
					const drifted = seekDriftExceeded(video.currentTime, sourceTime, tol);
					if (drifted || scrubber.pending) {
						scrubber.seek(sourceTime);
					}
					if (drifted && isActive) scheduleSeekFallback(originalSourceTime);
				}
			}
			if (video.playbackRate !== combinedRate) video.playbackRate = combinedRate;
			clearTimeout(audioCueTimer);
			if (audio) {
				// Seek once the playhead rests, so that playback starts in sync with the picture.
				if (isActive && !editorSession.isPlaying)
					audioCueTimer = setTimeout(() => {
						if (seekDriftExceeded(audio.currentTime, sourceTime, baseDriftThreshold))
							audioScheduler?.request(sourceTime);
					}, PAUSED_AUDIO_CUE_MS);
				if (activelyPlaying) {
					const audioDrift = Math.abs(audio.currentTime - sourceTime);
					if (
						seekDriftExceeded(audio.currentTime, sourceTime, baseDriftThreshold) &&
						(!audio.seeking || audioDrift > 1.0)
					)
						audioScheduler?.request(sourceTime);
				}
				if (audio.playbackRate !== combinedRate) audio.playbackRate = combinedRate;
			}
			if (activelyPlaying && video.paused && (!item.isReversed || conform !== null)) {
				playStartedAt = performance.now();
				void video.play().catch(() => undefined);
			}
			if (shuttleReverse && !video.paused) video.pause();
			if (activelyPlaying && proxyFallbackKind === 'seek') clearProxySeekFallback();
			if (activelyPlaying && audio?.paused) void audio.play().catch(() => undefined);
			if (shuttleReverse && audio && !audio.paused) audio.pause();
			if (item.isReversed && !conform && !video.paused) video.pause();
			if (!activelyPlaying && !video.paused) video.pause();
			if (!activelyPlaying && audio && !audio.paused) audio.pause();
			if (scopeSampleRequested && selected && !needsGpu && !deferEffects)
				requestAnimationFrame(() => publishScopeSample(video));
		};
		syncVideoFrame = sync;
		sync();
		const offPlay = editorSession.clock.on('play', sync);
		const offPause = editorSession.clock.on('pause', sync);
		const offRate = editorSession.clock.on('ratechange', sync);
		return () => {
			offPlay();
			offPause();
			offRate();
			if (syncVideoFrame === sync) syncVideoFrame = null;
			videoScheduler.detach();
			clearTimeout(audioCueTimer);
			audioScheduler?.detach();
		};
	});

	$effect(() => {
		void visualFrame;
		void active;
		syncVideoFrame?.();
	});

	$effect(() => {
		const canvas = compositionCanvas;
		const compositionId = nestedCompositionId;
		if (!compositionId || !canvas || !editorSession.project) return;
		const composition = sequenceStore.compositionById.get(compositionId);
		if (!composition) return;
		// Read overrides untracked here so editing control overrides updates items
		// in place via the separate effect below instead of tearing down decoders.
		const initialOverrides = untrack(() => nestedControlOverrides);
		const compositionItems = applyCompositionControlOverrides(
			composition.items,
			composition.compositionControls,
			initialOverrides
		);
		const projectSnapshot = {
			...editorSession.project,
			metadata: {
				width: composition.width,
				height: composition.height,
				fps: composition.fps,
				backgroundColor: composition.backgroundColor ?? '#000000'
			},
			timeline: {
				pointerTracks: composition.pointerTracks,
				items: compositionItems,
				tracks: composition.tracks,
				transitions: composition.transitions,
				compositions: sequenceStore.compositions
			}
		};
		const compositionSize = { width: composition.width, height: composition.height };
		canvas.width = composition.width;
		canvas.height = composition.height;
		let disposed = false;
		let renderer: TimelineFrameRenderer | null = null;
		let request = 0;
		let rendering = false;
		let requestedFrame = 0;
		let pendingItems: TimelineItem[] | null = null;
		const draw = async (frame: number) => {
			requestedFrame = frame;
			request++;
			if (rendering || disposed || !renderer) return;
			rendering = true;
			try {
				while (!disposed) {
					const revision = request;
					if (pendingItems !== null) {
						const nextItems = pendingItems;
						pendingItems = null;
						renderer.updateItems(nextItems);
					}
					let source: OffscreenCanvas;
					try {
						source = await renderer.render(requestedFrame);
					} catch (error) {
						if (disposed) return;
						if (revision !== request) continue;
						logger.warn('Could not render nested composition', error);
						return;
					}
					if (disposed) return;
					// Seek, playback, or override updates replace the pending frame while decode is busy.
					if (revision !== request) continue;
					const context = canvas.getContext('2d');
					if (!context) return;
					context.clearRect(0, 0, canvas.width, canvas.height);
					context.drawImage(source, 0, 0, canvas.width, canvas.height);
					compositionRevision += 1;
					onsourcechange?.();
					return;
				}
			} finally {
				rendering = false;
			}
		};
		const controller: NestedCompositionController = {
			render: (frame) => void draw(frame),
			applyItems: (items) => {
				pendingItems = items;
				const frame = untrack(() => nestedSourceFrame);
				if (frame !== null) void draw(frame);
			}
		};
		void import('#lib/video-editor/media/render-export.ts')
			.then(({ TimelineFrameRenderer: FrameRenderer }) => {
				if (disposed) return;
				renderer = new FrameRenderer(projectSnapshot, compositionSize);
				compositionController = controller;
				const initialFrame = untrack(() => nestedSourceFrame);
				if (initialFrame !== null) void draw(initialFrame);
			})
			.catch((error) => {
				if (!disposed) logger.warn('Could not load nested composition renderer', error);
			});
		return () => {
			disposed = true;
			if (compositionController === controller) compositionController = null;
			renderer?.dispose();
			renderer = null;
		};
	});

	$effect(() => {
		const controller = compositionController;
		const compositionId = nestedCompositionId;
		const overrides = nestedControlOverrides;
		if (!controller || !compositionId) return;
		const composition = untrack(() => sequenceStore.compositionById.get(compositionId));
		if (!composition) return;
		const updatedItems = applyCompositionControlOverrides(
			composition.items,
			composition.compositionControls,
			overrides
		);
		controller.applyItems(updatedItems);
	});

	$effect(() => {
		const frame = nestedSourceFrame;
		const controller = compositionController;
		if (frame !== null) controller?.render(frame);
	});

	$effect(() => {
		const sourceUrl = url;
		lottieBytes = null;
		if (item.type !== 'lottie' || !sourceUrl) return;
		let disposed = false;
		void fetch(sourceUrl)
			.then((response) => response.arrayBuffer())
			.then((buffer) => {
				if (!disposed) lottieBytes = new Uint8Array(buffer);
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
		};
	});

	$effect(() => {
		const bytes = lottieBytes;
		const animationId = item.lottieAnimationId;
		const themeId = item.lottieThemeId;
		const textOverrides = item.lottieTextOverrides;
		const colorOverrides = item.lottieColorOverrides;
		const slotOverrides = item.lottieSlotOverrides;
		lottieSpec = null;
		if (item.type !== 'lottie' || !bytes) return;
		let disposed = false;
		void Promise.resolve(
			resolveLottieRenderSpec(bytes, {
				animationId,
				themeId,
				textOverrides,
				colorOverrides,
				slotOverrides
			})
		)
			.then((spec) => {
				if (!disposed) lottieSpec = spec;
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
		};
	});

	$effect(() => {
		const canvas = lottieCanvas;
		const sourceUrl = url;
		const spec = lottieSpec;
		if (item.type !== 'lottie' || !canvas || !sourceUrl || !spec) return;
		lottieReadyRevision = 0;
		lottieRevision = 0;
		let disposed = false;
		let activeRenderer: LottieRenderer | null = null;
		void import('#lib/video-editor/lottie/frame-provider.ts')
			.then(({ LottieRenderer: RuntimeLottieRenderer }) => {
				if (disposed) return;
				const renderer = new RuntimeLottieRenderer(canvas, {
					...(spec.data ? { data: spec.data } : { src: sourceUrl }),
					themeData: spec.themeData ?? undefined,
					slots: spec.slots ?? undefined
				});
				activeRenderer = renderer;
				lottieRenderer = renderer;
				void renderer.ready.then(() => {
					if (!disposed) lottieReadyRevision = untrack(() => lottieReadyRevision) + 1;
				});
			})
			.catch((error) => {
				if (!disposed) logger.warn('Could not load Lottie renderer', error);
			});
		return () => {
			disposed = true;
			activeRenderer?.destroy();
			if (activeRenderer && lottieRenderer === activeRenderer) lottieRenderer = null;
			activeRenderer = null;
		};
	});

	$effect(() => {
		const renderer = lottieRenderer;
		const canvas = lottieCanvas;
		const ready = lottieReadyRevision;
		const frame = visualFrame;
		if (!renderer || !canvas || !ready || item.type !== 'lottie' || !renderer.isLoaded) return;
		const width = Math.max(1, Math.round(transform.width ?? item.sourceWidth ?? canvasWidth));
		const height = Math.max(1, Math.round(transform.height ?? item.sourceHeight ?? canvasHeight));
		renderer.resize(width, height);
		renderer.renderFrame(
			mapTimelineFrameToLottieFrame({
				localFrame: frame - item.from + (item.lottiePhaseOffset ?? 0),
				projectFps: editorSession.fps,
				speed: item.speed ?? 1,
				totalFrames: item.lottieTotalFrames ?? 1,
				frameRate: item.lottieFrameRate ?? item.sourceFps ?? 30,
				loop: item.lottieLoop ?? true,
				reversed: item.lottieReversed,
				loopMode: item.lottieLoopMode,
				segmentStart: item.lottieSegmentStart,
				segmentEnd: item.lottieSegmentEnd
			})
		);
		lottieRevision = untrack(() => lottieRevision) + 1;
		onsourcechange?.();
		if (scopeSampleRequested && selected && !needsGpu && !deferEffects) publishScopeSample(canvas);
	});

	$effect(() => {
		const image = imageElement;
		const imageUrl = url;
		decodedImageElement = null;
		if (!image || !imageUrl) return;
		let disposed = false;
		const decode = () => {
			void image
				.decode()
				.then(() => {
					if (!disposed) {
						decodedImageElement = image;
						onsourcechange?.();
					}
				})
				.catch(() => undefined);
		};
		if (image.complete) decode();
		else image.addEventListener('load', decode);
		return () => {
			disposed = true;
			image.removeEventListener('load', decode);
		};
	});

	// Animated GIF/WebP: subscribe to extracted frames and paint the exact
	// frame for the current timeline position (speed- and reverse-aware).
	// While extraction runs or fails, the static <img> first frame stays
	// visible as the fallback.
	$effect(() => {
		if (!isAnimatedImageItem || !item.mediaId) {
			animatedFrames = null;
			animatedRevision = 0;
			return;
		}
		animatedRevision = 0;
		let disposed = false;
		const unsubscribe = animatedImageCache.subscribe(item.mediaId, (frames) => {
			untrack(() => {
				if (disposed || !frames.isComplete) return;
				animatedFrames = frames;
				animatedRevision += 1;
				onsourcechange?.();
			});
		});
		const media = mediaPool.get(item.mediaId);
		if (media) void animatedImageCache.getAnimatedImage(media).catch(() => undefined);
		return () => {
			disposed = true;
			unsubscribe();
		};
	});

	$effect(() => {
		const canvas = animatedCanvas;
		const frames = animatedFrames;
		const revision = animatedRevision;
		const frame = visualFrame;
		const shouldPublishScopeSample = scopeSampleRequested && selected && !needsGpu && !deferEffects;
		if (!canvas || !frames || revision === 0) return;
		if (canvas.width !== frames.width) canvas.width = frames.width;
		if (canvas.height !== frames.height) canvas.height = frames.height;
		const context = canvas.getContext('2d');
		if (!context) return;
		const index = animatedFrameIndexForItem({
			frame,
			fromFrame: item.from,
			sourceStart: item.sourceStart,
			sourceFps: item.sourceFps,
			fps: editorSession.fps,
			speed: item.speed ?? 1,
			reversed: item.isReversed === true,
			totalDurationMs: frames.totalDurationMs,
			cumulativeDelaysMs: frames.cumulativeDelaysMs
		});
		const pendingRaf = requestAnimationFrame(() => {
			const bitmap = frames.frames[index];
			if (!bitmap) return;
			context.clearRect(0, 0, canvas.width, canvas.height);
			context.drawImage(bitmap, 0, 0);
			onsourcechange?.();
			if (shouldPublishScopeSample) publishScopeSample(canvas);
		});
		return () => {
			cancelAnimationFrame(pendingRaf);
		};
	});

	// HDR video preview: while playing, let the browser's <video> play smoothly
	// without stalling on WebCodecs; when paused, decode and paint the exact
	// shared WASM SIMD tone-mapped picture (falling back to <video> on any error).
	const hdrMedia = $derived(
		isHdrVideoItem && active ? mediaPool.get(item.mediaId ?? '') : undefined
	);
	const hdrStreamIndex = $derived(item.videoStreamIndex);
	const showHdrCanvas = $derived(isHdrVideoItem && !editorSession.isPlaying && hdrRevision > 0);

	$effect(() => {
		const media = hdrMedia;
		const streamIndex = hdrStreamIndex;
		hdrRevision = 0;
		if (!media) return;
		let provider: HdrPreviewFrameProvider | null = null;
		let gone = false;
		void import('#lib/video-editor/media/hdr-preview-decoder.ts').then(
			({ HdrPreviewFrameProvider: Provider }) => {
				if (gone) return;
				provider = new Provider(media, streamIndex);
				hdrProvider = provider;
			},
			// The browser's own picture stays when this part cannot load.
			() => undefined
		);
		return () => {
			gone = true;
			provider?.dispose();
			hdrProvider = null;
		};
	});

	$effect(() => {
		const canvas = hdrCanvas;
		const provider = hdrProvider;
		const frame = visualFrame;
		const isPlayingNow = editorSession.isPlaying;
		const shouldPublishScopeSample = scopeSampleRequested && selected && !needsGpu && !deferEffects;
		if (!isHdrVideoItem || !active || !canvas || !provider) return;
		if (isPlayingNow) {
			provider.cancel();
			hdrRevision = 0;
			return;
		}
		const sourceSeconds = frameToSourceSeconds(item, frame, editorSession.fps);
		const maxEdge = Math.max(previewPixelWidth ?? canvasWidth, previewPixelHeight ?? canvasHeight);
		provider.requestFrame(
			sourceSeconds,
			canvas,
			() => {
				if (editorSession.isPlaying) return;
				hdrRevision = untrack(() => hdrRevision) + 1;
				onsourcechange?.();
				if (shouldPublishScopeSample) publishScopeSample(canvas);
			},
			() => {
				// Visible fallback: show the native <video> element instead of a stale/blank canvas.
				hdrRevision = 0;
				onsourcechange?.();
			},
			maxEdge
		);
	});

	function sourceReferenceSize(width: number, height: number) {
		if (item.type !== 'video') return { width, height };
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		return {
			width: media?.width ?? item.sourceWidth ?? width,
			height: media?.height ?? item.sourceHeight ?? height
		};
	}

	function rawSource() {
		if (resolved.type === 'image' && animatedCanvas && animatedFrames && animatedRevision > 0) {
			return {
				source: animatedCanvas,
				width: animatedCanvas.width,
				height: animatedCanvas.height
			};
		}
		if (resolved.type === 'video' && showHdrCanvas && hdrCanvas?.width && hdrCanvas.height) {
			return {
				source: hdrCanvas,
				width: hdrCanvas.width,
				height: hdrCanvas.height,
				referenceSize: sourceReferenceSize(hdrCanvas.width, hdrCanvas.height)
			};
		}
		if (
			resolved.type === 'video' &&
			proxyFallbackVisible &&
			proxyFallbackCanvas?.width &&
			proxyFallbackCanvas.height
		) {
			return {
				source: proxyFallbackCanvas,
				width: proxyFallbackCanvas.width,
				height: proxyFallbackCanvas.height,
				referenceSize: sourceReferenceSize(proxyFallbackCanvas.width, proxyFallbackCanvas.height)
			};
		}
		if (resolved.type === 'video' && mediaElement?.videoWidth && mediaElement.videoHeight) {
			return {
				source: mediaElement,
				width: mediaElement.videoWidth,
				height: mediaElement.videoHeight,
				referenceSize: sourceReferenceSize(mediaElement.videoWidth, mediaElement.videoHeight)
			};
		}
		if (resolved.type === 'image' && decodedImageElement) {
			return {
				source: decodedImageElement,
				width: decodedImageElement.naturalWidth,
				height: decodedImageElement.naturalHeight
			};
		}
		if (resolved.type === 'lottie' && lottieCanvas && lottieRevision > 0) {
			return {
				source: lottieCanvas,
				width: lottieCanvas.width,
				height: lottieCanvas.height
			};
		}
		if (['text', 'subtitle', 'shape'].includes(resolved.type) && rasterCanvas) {
			paintRaster(rasterCanvas);
			return {
				source: rasterCanvas,
				width: rasterCanvas.width,
				height: rasterCanvas.height
			};
		}
		if (resolved.type === 'composition' && compositionCanvas && compositionRevision > 0) {
			return {
				source: compositionCanvas,
				width: compositionCanvas.width,
				height: compositionCanvas.height
			};
		}
		return null;
	}

	$effect(() => {
		const register = registersource;
		const itemId = item.id;
		if (!register) return;
		register(itemId, rawSource);
		return () => register(itemId, null);
	});

	$effect(() => {
		if (!needsGpu) {
			sharedGpu = null;
			return;
		}
		const acquired = acquireSharedGpuCompositor();
		if (!acquired) return;
		sharedGpu = acquired;
		return () => {
			releaseSharedGpuCompositor();
			if (sharedGpu === acquired) sharedGpu = null;
		};
	});

	$effect(() => {
		const video = mediaElement;
		const fallback = proxyFallbackCanvas;
		const image = imageElement;
		const decodedImage = decodedImageElement;
		const raster = rasterCanvas;
		const nested = compositionCanvas;
		const lottie = lottieCanvas;
		const canvas = gpuCanvas;
		const heldGpu = sharedGpu;
		const revision = rasterRevision;
		const animationRevision = lottieRevision;
		const fallbackRevision = proxyFallbackRevision;
		const settledVideoRevision = videoRevision;
		const settledHdrRevision = hdrRevision;
		const hdrMode = showHdrCanvas;
		const hdrSource = hdrCanvas;
		const effects = gpuEffects;
		const itemType = item.type;
		const blendMode = item.blendMode ?? 'normal';
		const timeVarying = hasTimeVaryingGpuEffect;
		const maxW = previewPixelWidth;
		const maxH = previewPixelHeight;
		const scale = previewScale;
		const share = { x: layerShareX, y: layerShareY };
		const perPixel = gpuEffectsArePerPixel(effects);
		void settledVideoRevision;
		void settledHdrRevision;
		if (!canvas || !heldGpu || !needsGpu) return;
		let gpu = heldGpu;
		if (['text', 'subtitle', 'shape'].includes(itemType) && revision === 0) return;
		if (itemType === 'lottie' && animationRevision === 0) return;
		if (itemType === 'composition' && compositionRevision === 0) return;

		// Reuse one shared WebGL2 context across all clips and present via zero-copy
		// ImageBitmap transfer when OffscreenCanvas is available.
		const useBitmapTransfer = gpu.canvas instanceof OffscreenCanvas;
		const bitmapCtx = useBitmapTransfer ? canvas.getContext('bitmaprenderer') : null;
		const copyCtx = bitmapCtx ? null : canvas.getContext('2d');
		if (!bitmapCtx && !copyCtx) return;

		let pendingRaf: number | null = null;
		let vfcHandle: number | null = null;
		let lastSource: CanvasImageSource | null = null;
		let lastVideoTime = Number.NaN;
		let lastRenderW = 0;
		let lastRenderH = 0;
		let lastDrawnFrame = -1;
		let vfcPresentedFrames = -1;

		const sourceTokenFor = (source: CanvasImageSource): string | undefined => {
			if (source instanceof HTMLImageElement) {
				return source.currentSrc ? `img:${source.currentSrc}` : undefined;
			}
			if (source instanceof HTMLVideoElement) {
				if (source.seeking || source.readyState < 2) return undefined;
				if (!editorSession.isPlaying) {
					return `vid:${source.currentSrc}:${settledVideoRevision}:${vfcPresentedFrames}:${source.currentTime}`;
				}
				if (vfcPresentedFrames >= 0) {
					return `vid:${source.currentSrc}:${settledVideoRevision}:vfc:${vfcPresentedFrames}`;
				}
			}
			return undefined;
		};

		const draw = (force = false) => {
			gpu = liveSharedGpuCompositor(gpu);
			const source =
				itemType === 'video'
					? hdrMode && hdrSource?.width && hdrSource.height
						? hdrSource
						: proxyFallbackVisible && fallbackRevision > 0
							? fallback
							: video
					: itemType === 'image'
						? animatedRevision > 0 && animatedCanvas
							? animatedCanvas
							: decodedImage
						: itemType === 'lottie'
							? lottie
							: itemType === 'composition'
								? nested
								: raster;
			if (!source) return;
			const width =
				source instanceof HTMLVideoElement
					? source.videoWidth
					: source instanceof HTMLImageElement
						? source.naturalWidth
						: source.width;
			const height =
				source instanceof HTMLVideoElement
					? source.videoHeight
					: source instanceof HTMLImageElement
						? source.naturalHeight
						: source.height;
			if (!width || !height) return;
			const effectiveScale = perPixel
				? Math.min(scale, gpuPreviewScale({ width, height }, { width: maxW, height: maxH }, share))
				: scale;
			const renderWidth = Math.max(1, Math.round(width * effectiveScale));
			const renderHeight = Math.max(1, Math.round(height * effectiveScale));
			const frame = untrack(() => visualFrame);
			if (
				!force &&
				source === lastSource &&
				renderWidth === lastRenderW &&
				renderHeight === lastRenderH
			) {
				const sameFrame = frame === lastDrawnFrame;
				if (source instanceof HTMLVideoElement) {
					if (source.currentTime === lastVideoTime && (!timeVarying || sameFrame)) return;
				} else if (sameFrame) {
					return;
				}
			}
			const rendered = gpu.compositor.render(source, renderWidth, renderHeight, effects, {
				time: frame / editorSession.fps,
				progress: clipProgress(item, frame),
				blendMode,
				referenceSize: sourceReferenceSize(width, height),
				sourceToken: sourceTokenFor(source)
			});
			if (rendered) {
				if (canvas.width !== renderWidth) canvas.width = renderWidth;
				if (canvas.height !== renderHeight) canvas.height = renderHeight;
				if (bitmapCtx && gpu.canvas instanceof OffscreenCanvas) {
					bitmapCtx.transferFromImageBitmap(gpu.canvas.transferToImageBitmap());
				} else if (copyCtx) {
					copyCtx.globalCompositeOperation = 'copy';
					copyCtx.drawImage(gpu.canvas, 0, 0, renderWidth, renderHeight);
				}
				lastSource = source;
				lastVideoTime = source instanceof HTMLVideoElement ? source.currentTime : Number.NaN;
				lastRenderW = renderWidth;
				lastRenderH = renderHeight;
				lastDrawnFrame = frame;
			}
			canvas.hidden = !rendered;
			if (itemType === 'image' && image) image.style.visibility = rendered ? 'hidden' : '';
			else if (source instanceof HTMLVideoElement || source instanceof HTMLCanvasElement)
				source.style.visibility = rendered ? 'hidden' : '';
			if (scopeSampleRequested && selected) publishScopeSample(rendered ? canvas : source);
		};

		const scheduleDraw = () => {
			if (pendingRaf !== null) return;
			pendingRaf = requestAnimationFrame(() => {
				pendingRaf = null;
				draw(false);
			});
		};

		// SAFETY: `'requestVideoFrameCallback' in video` guarantees the browser exposes
		// the HTMLVideoElement video frame callback pair on this video element.
		const videoWithVfc =
			itemType === 'video' && video && 'requestVideoFrameCallback' in video
				? (video as HTMLVideoElement & {
						requestVideoFrameCallback: (
							cb: (now: DOMHighResTimeStamp, metadata: { presentedFrames?: number }) => void
						) => number;
						cancelVideoFrameCallback: (id: number) => void;
					})
				: null;

		const pumpVideoFrames = () => {
			if (!videoWithVfc) return;
			vfcHandle = videoWithVfc.requestVideoFrameCallback((_now, metadata) => {
				vfcHandle = null;
				if (metadata?.presentedFrames !== undefined) {
					vfcPresentedFrames = metadata.presentedFrames;
				}
				draw(true);
				if (editorSession.isPlaying) pumpVideoFrames();
			});
		};

		draw(true);
		if (videoWithVfc && editorSession.isPlaying) pumpVideoFrames();
		const offFrame = editorSession.clock.on('framechange', () => {
			// When requestVideoFrameCallback is driving a playing video with static effects,
			// let decoded video frames trigger GPU uploads instead of re-uploading stale frames.
			if (videoWithVfc && editorSession.isPlaying && !timeVarying && !proxyFallbackVisible) return;
			scheduleDraw();
		});
		const offPlay = editorSession.clock.on('play', () => {
			draw(false);
			if (videoWithVfc && vfcHandle === null) pumpVideoFrames();
		});
		const offPause = editorSession.clock.on('pause', () => {
			if (videoWithVfc && vfcHandle !== null) {
				videoWithVfc.cancelVideoFrameCallback(vfcHandle);
				vfcHandle = null;
			}
			scheduleDraw();
		});
		return () => {
			if (pendingRaf !== null) cancelAnimationFrame(pendingRaf);
			if (videoWithVfc && vfcHandle !== null) videoWithVfc.cancelVideoFrameCallback(vfcHandle);
			offFrame();
			offPlay();
			offPause();
			canvas.hidden = true;
			if (video) video.style.visibility = '';
			if (fallback) fallback.style.visibility = '';
			if (image) image.style.visibility = '';
			if (raster) raster.style.visibility = '';
			if (lottie) lottie.style.visibility = '';
		};
	});

	$effect(() => {
		const image = decodedImageElement;
		const raster = rasterCanvas;
		const revision = rasterRevision;
		if (
			!scopeSampleRequested ||
			!selected ||
			needsGpu ||
			deferEffects ||
			item.type === 'video' ||
			item.type === 'lottie'
		)
			return;
		const source =
			item.type === 'image'
				? animatedRevision > 0 && animatedCanvas
					? animatedCanvas
					: image
				: item.type === 'composition'
					? compositionCanvas
					: raster;
		if (!source || (['text', 'subtitle', 'shape'].includes(item.type) && revision === 0)) return;
		const frame = requestAnimationFrame(() => publishScopeSample(source));
		return () => cancelAnimationFrame(frame);
	});

	function publishScopeSample(source: CanvasImageSource): void {
		if (colorPreviewStore.scopeSampleItemId !== item.id) return;
		const now = performance.now();
		const playing = editorSession.isPlaying;
		if (!scopeCaptureDue(lastScopeAt, now, playing)) return;
		lastScopeAt = now;
		const { width, height } = resolveScopeSampleSize(playing);
		if (scopeSamples.gpuReader) {
			scopeSamples.publishBitmap(item.id, source, width, height);
			return;
		}
		const sample = captureScopeSample(source, width, height);
		if (sample) scopeSamples.publishCanvas(item.id, sample.canvas);
		else scopeSamples.clear(item.id);
	}
</script>

<div
	class="absolute overflow-hidden"
	data-preview-item={item.id}
	style={layerStyle}
	style:visibility={!active || hideContent || resolved.isMask ? 'hidden' : undefined}
	role="presentation"
	aria-hidden={!active || deferEffects ? 'true' : undefined}
	onpointerdown={onselect}
>
	{#if resolved.type === 'video' && previewMediaUrl}
		<!-- Pooled <video> element mounts here to keep decoders warm across cuts and scrubs. -->
		<div
			bind:this={videoHost}
			class="absolute"
			style={mediaCropStyle}
			style:visibility={showHdrCanvas ? 'hidden' : undefined}
		></div>
		{#if isHdrVideoItem}
			<canvas
				bind:this={hdrCanvas}
				class="absolute object-fill"
				style={mediaCropStyle}
				hidden={!showHdrCanvas || needsGpu || deferEffects}
				aria-hidden="true"
				data-hdr-preview-canvas={item.id}
			></canvas>
		{/if}
		{#if usesSeparateProxyAudio && audioUrl}
			<!-- svelte-ignore a11y_media_has_caption -- proxy visuals keep source audio hidden -->
			<audio bind:this={proxyAudioElement} src={audioUrl}></audio>
		{/if}
	{:else if resolved.type === 'image' && url}
		<img
			bind:this={imageElement}
			src={url}
			alt=""
			class="absolute object-fill"
			style={`${mediaCropStyle};image-orientation:from-image`}
			hidden={animatedRevision > 0}
		/>
		{#if isAnimatedImageItem}
			<canvas
				bind:this={animatedCanvas}
				class="absolute object-fill"
				style={mediaCropStyle}
				hidden={!animatedFrames || animatedRevision === 0}
				aria-hidden="true"
				data-animated-frame-canvas={item.id}
			></canvas>
		{/if}
	{:else if resolved.type === 'lottie' && url}
		<canvas bind:this={lottieCanvas} class="absolute object-fill" style={mediaCropStyle}></canvas>
	{:else if resolved.type === 'composition'}
		<canvas bind:this={compositionCanvas} class="absolute object-fill" style={mediaCropStyle}
		></canvas>
	{:else if resolved.type === 'text'}
		<div class="absolute size-full" role="img" aria-label={resolved.text ?? resolved.label}>
			<canvas bind:this={rasterCanvas} class="size-full object-fill" aria-hidden="true"></canvas>
		</div>
	{:else if resolved.type === 'subtitle'}
		<div class="absolute size-full" role="img" aria-label={activeSubtitle?.text ?? resolved.label}>
			<canvas bind:this={rasterCanvas} class="size-full object-fill" aria-hidden="true"></canvas>
		</div>
	{:else if resolved.type === 'shape'}
		<div class="absolute size-full" role="img" aria-label={resolved.label}>
			<canvas bind:this={rasterCanvas} class="size-full object-fill" aria-hidden="true"></canvas>
		</div>
	{/if}
	{#if needsGpu}
		<canvas
			bind:this={gpuCanvas}
			data-gpu-preview
			class="absolute object-fill"
			style={['video', 'image', 'lottie'].includes(resolved.type) ? mediaCropStyle : ''}
			aria-hidden="true"
			hidden
		></canvas>
	{/if}
	{#if resolved.type === 'video'}
		<canvas
			bind:this={proxyFallbackCanvas}
			class="absolute object-fill"
			style={mediaCropStyle}
			hidden={!proxyFallbackVisible || needsGpu || deferEffects}
			aria-hidden="true"
			data-proxy-seek-fallback
			data-seek-fallback
		></canvas>
	{/if}
</div>
