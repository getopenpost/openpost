<script lang="ts">
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
	import { createVideoScrubber } from '../preview/video-scrubber';
	import { onDestroy, onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mergeProps } from 'bits-ui';
	import { showToast } from '#lib/toast.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { getAutomaticProxy } from '#lib/video-editor/media/proxy-client.ts';
	import { LottieRenderer } from '#lib/video-editor/lottie/frame-provider.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		effectiveMediaTracks,
		trackBadges
	} from '#lib/video-editor/timeline/utils/track-groups.ts';
	import { trackTargets } from '#lib/video-editor/timeline/stores/track-target-store.svelte.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import {
		applySourceEdit,
		SourceEditError,
		type SourcePatchTarget
	} from '#lib/video-editor/source-monitor/source-edit.ts';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
	import { shortcutCommandLabels } from '#lib/video-editor/commands/shortcut-labels.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { isAc3AudioCodec } from '@openpost/editor-shared/media';
	import {
		getBrowserMediaPlaybackRate,
		getNextShuttleRate,
		getShuttleMediaPlaybackRate
	} from '#lib/video-editor/preview/shuttle.ts';
	import { sourceHoverStore } from '#lib/video-editor/source-monitor/source-hover.svelte.ts';
	import { createReverseShuttleScheduler } from '#lib/video-editor/audio/reverse-shuttle-scheduler.ts';
	import { attachAudioSourceToMixer } from '#lib/video-editor/audio/audio-mixer.ts';
	import ShuttleIndicator from '#lib/video-editor/components/shuttle-indicator.svelte';
	import {
		decodedPreviewAudio,
		previewAudioContext
	} from '#lib/video-editor/audio/reverse-preview-audio.ts';
	import SourceAudioWaveform from './source-audio-waveform.svelte';
	import { Slider } from '#lib/components/ui/slider/index.ts';

	let {
		mediaId,
		onclose,
		onedit,
		oninserted = () => undefined,
		onmounted = () => undefined,
		rangeAction,
		ranges = []
	}: {
		mediaId: string;
		onclose: () => void;
		onedit: () => void;
		oninserted?: (ids: string[]) => void;
		/** Receives the monitor once it is in the document, for focus handoff. */
		onmounted?: (monitor: HTMLElement) => void;
		/**
		 * Quick trim: the edit row becomes one Keep range or Remove range action on
		 * the marked In to Out, in source seconds, and the monitor stays open.
		 */
		rangeAction?: { mode: 'keep' | 'remove'; run: (range: { start: number; end: number }) => void };
		/** Kept ranges in source seconds, drawn on the scrubber. */
		ranges?: ReadonlyArray<{ start: number; end: number }>;
	} = $props();

	const media = $derived(mediaPool.get(mediaId));
	const kind = $derived.by(() => {
		if (!media) return 'video';
		if (media.tags.includes('lottie')) return 'lottie';
		if (media.tags.includes('audio')) return 'audio';
		if (media.tags.includes('image')) return 'image';
		return 'video';
	});
	const sourceFps = $derived(Math.max(1, media?.fps || editorSession.fps));
	const durationFrames = $derived.by(() => {
		if (!media) return 1;
		if (kind === 'image') return Math.max(1, Math.round(editorSession.fps * 3));
		if (kind === 'lottie' && media.lottieTotalFrames) return Math.max(1, media.lottieTotalFrames);
		return Math.max(1, Math.round(media.duration * sourceFps));
	});
	const hasVideo = $derived(kind !== 'audio');
	const hasAudio = $derived(
		media?.audioCodecSupported !== false &&
			(kind === 'audio' || (kind === 'video' && !!media?.audioCodec))
	);
	const needsCustomAudio = $derived(hasAudio && isAc3AudioCodec(media?.audioCodec));
	const destinationTracks = $derived(effectiveMediaTracks(timelineStore.tracks));
	const badges = $derived(trackBadges(timelineStore.tracks));
	/** Patches follow the targets in the track headers; "New track" is local to the next edit. */
	function patchOptions(patchKind: 'video' | 'audio') {
		return destinationTracks
			.filter((track) => (track.kind === 'audio') === (patchKind === 'audio') && !track.locked)
			.map((track) => ({ id: track.id, badge: badges.get(track.id) ?? '', name: track.name }))
			.toSorted((left, right) =>
				left.badge.localeCompare(right.badge, undefined, { numeric: true })
			);
	}
	function patchLabel(patchKind: 'video' | 'audio', target: SourcePatchTarget): string {
		if (target === 'create') return m.video_editor_source_target_create();
		const id = trackTargets.resolve(timelineStore.tracks, patchKind);
		return (id && badges.get(id)) || m.video_editor_source_target_create();
	}

	let sourceUrl = $state('');
	let sourceAudioUrl = $state('');
	let loadError = $state('');
	let proxyProgress = $state<number | null>(null);
	let currentFrame = $state(0);
	let inPoint = $state(0);
	let outPoint = $state(1);
	let marksActive = $state(false);
	let initializedMediaId = $state('');
	let playing = $state(false);
	let showFrames = $state(false);
	let videoEnabled = $state(true);
	let audioEnabled = $state(true);
	let videoTarget = $state<SourcePatchTarget>('auto');
	let audioTarget = $state<SourcePatchTarget>('auto');
	let mediaElement = $state<HTMLMediaElement>();
	let proxyAudioElement = $state<HTMLAudioElement>();
	let customAudioBuffer = $state<AudioBuffer | null>(null);
	let customAudioSource: AudioBufferSourceNode | null = null;
	let customAudioStartedAt = 0;
	let customAudioStartedOffset = 0;
	let lottieCanvas = $state<HTMLCanvasElement>();
	let lottieRenderer: LottieRenderer | null = null;
	let animationFrame = 0;
	let playbackStartedAt = 0;
	let playbackStartFrame = 0;
	let sourcePlaybackRate = $state(1);
	let sourceShuttleActive = $state(false);
	let shuttleScheduler: ReturnType<typeof createReverseShuttleScheduler> | null = null;
	let shuttleGainNode: GainNode | null = null;
	let detachShuttle: (() => void) | null = null;
	let monitorElement = $state<HTMLElement>();
	let stripElement = $state<HTMLElement>();
	let rangeDragStartX = 0;
	let rangeDragStartIn = 0;
	let rangeDragStartOut = 1;
	type SourceLoadError = Error | DOMException;

	const selectionLeft = $derived((inPoint / durationFrames) * 100);
	const selectionWidth = $derived(((outPoint - inPoint) / durationFrames) * 100);
	const displayPosition = $derived(showFrames ? `${currentFrame}f` : formatTimecode(currentFrame));
	const displayDuration = $derived(
		showFrames ? `${durationFrames}f` : formatTimecode(durationFrames)
	);

	$effect(() => {
		if (!media || initializedMediaId === media.id) return;
		initializedMediaId = media.id;
		currentFrame = 0;
		inPoint = 0;
		outPoint = durationFrames;
		marksActive = false;
		videoEnabled = hasVideo;
		audioEnabled = hasAudio;
	});

	$effect(() => {
		if (initializedMediaId && !media) onclose();
	});

	$effect(() => {
		if (!media) return;
		let disposed = false;
		const controller = new AbortController();
		const objectUrls: string[] = [];
		loadError = '';
		proxyProgress = media.videoCodecSupported === false ? 0 : null;
		void resolveMediaBlob(media)
			.then(async (blob) => {
				if (disposed) return;
				const originalUrl = URL.createObjectURL(blob);
				objectUrls.push(originalUrl);
				if (media.videoCodecSupported !== false) {
					sourceUrl = originalUrl;
					return;
				}
				sourceAudioUrl = originalUrl;
				const proxy = await getAutomaticProxy(
					media,
					(progress) => {
						if (!disposed) proxyProgress = progress;
					},
					controller.signal
				);
				if (disposed) return;
				const proxyUrl = URL.createObjectURL(proxy);
				objectUrls.push(proxyUrl);
				sourceUrl = proxyUrl;
				proxyProgress = null;
			})
			.catch((error: SourceLoadError) => {
				if (!disposed && !isAbortError(error)) {
					loadError = toUserMessage(error, m.video_editor_proxy_failed());
					proxyProgress = null;
				}
			});
		return () => {
			disposed = true;
			controller.abort();
			sourceUrl = '';
			sourceAudioUrl = '';
			proxyProgress = null;
			for (const url of objectUrls) URL.revokeObjectURL(url);
		};
	});

	$effect(() => {
		if (kind !== 'lottie' || !lottieCanvas || !sourceUrl) return;
		const renderer = new LottieRenderer(lottieCanvas, { src: sourceUrl, autoResize: true });
		lottieRenderer = renderer;
		void renderer.ready.then(() => renderer.renderFrame(currentFrame));
		return () => {
			if (lottieRenderer === renderer) lottieRenderer = null;
			renderer.destroy();
		};
	});

	$effect(() => {
		const audioUrl = sourceAudioUrl || sourceUrl;
		const codec = media?.audioCodec;
		if (!needsCustomAudio || !audioUrl) {
			customAudioBuffer = null;
			stopCustomAudio();
			return;
		}
		let stale = false;
		void decodedPreviewAudio(audioUrl, codec)
			.then((buffer) => {
				if (!stale) customAudioBuffer = buffer;
			})
			.catch((error) => {
				if (!stale) loadError = toUserMessage(error, m.video_editor_source_audio_failed());
			});
		return () => {
			stale = true;
			stopCustomAudio();
		};
	});

	$effect(() => {
		lottieRenderer?.renderFrame(currentFrame);
	});

	onDestroy(() => {
		shuttleScheduler?.dispose();
		if (shuttleGainNode) {
			shuttleGainNode.disconnect();
			detachShuttle?.();
		}
		cancelAnimationFrame(animationFrame);
		stopCustomAudio();
		lottieRenderer?.destroy();
		sourceHoverStore.setHovered(false);
		sourceHoverStore.setFocused(false);
		sourceHoverStore.setActive(false);
	});

	onMount(() => {
		if (monitorElement) onmounted(monitorElement);
		const unregisterLocal = editorCommands.register(localCommands, {
			surface: {
				scope: 'source',
				isActive: (event) =>
					!!monitorElement &&
					((event.target instanceof Node && monitorElement.contains(event.target)) ||
						monitorElement.matches(':hover') ||
						sourceHoverStore.isActive)
			}
		});
		const unregisterEdits = editorCommands.register(editCommands);
		window.addEventListener('pointerdown', trackActiveMonitor, true);
		return () => {
			unregisterLocal();
			unregisterEdits();
			window.removeEventListener('pointerdown', trackActiveMonitor, true);
			sourceHoverStore.setActive(false);
		};
	});

	$effect(() => {
		const isPlaying = playing;
		const rate = sourcePlaybackRate;
		const isReverse = rate < 0 && isPlaying;
		const url = sourceAudioUrl || sourceUrl;
		if (!isReverse || !url || !hasAudio) {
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
		// Stop forward paths before grains
		mediaElement?.pause();
		proxyAudioElement?.pause();
		stopCustomAudio();
		void decodedPreviewAudio(url, media?.audioCodec)
			.then((buffer) => {
				if (stale || !buffer) return;
				const context = previewAudioContext();
				const gain = context.createGain();
				gain.gain.value = 1;
				const detach = attachAudioSourceToMixer(gain, `source-shuttle:${mediaId}`);
				shuttleGainNode = gain;
				detachShuttle = detach;
				const scheduler = createReverseShuttleScheduler({
					context,
					buffer,
					bufferStartSeconds: 0,
					getSourceTimeAtOffset: (offset) => currentFrame / sourceFps + offset * sourcePlaybackRate,
					getTransportRate: () => sourcePlaybackRate,
					getGain: () => 1,
					destination: gain
				});
				shuttleScheduler = scheduler;
				scheduler.start();
			})
			.catch((error) => {
				if (!stale) loadError = toUserMessage(error, m.video_editor_source_audio_failed());
			});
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

	function trackActiveMonitor(event: PointerEvent): void {
		sourceHoverStore.setActive(
			event.target instanceof Node && monitorElement?.contains(event.target) === true
		);
	}

	function frameFromStrip(clientX: number): number {
		const rect = stripElement?.getBoundingClientRect();
		if (!rect || rect.width <= 0) return currentFrame;
		return Math.round(((clientX - rect.left) / rect.width) * durationFrames);
	}

	function setMark(edge: 'in' | 'out', frame: number): void {
		if (edge === 'in') inPoint = Math.max(0, Math.min(frame, outPoint - 1));
		else outPoint = Math.min(durationFrames, Math.max(frame, inPoint + 1));
		marksActive = true;
	}

	function dragMark(event: PointerEvent, edge: 'in' | 'out'): void {
		if (!(event.currentTarget instanceof HTMLElement)) return;
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		setMark(edge, frameFromStrip(event.clientX));
		seek(edge === 'in' ? inPoint : Math.max(0, outPoint - 1));
	}

	function markKeydown(event: KeyboardEvent, edge: 'in' | 'out'): void {
		const current = edge === 'in' ? inPoint : outPoint;
		const step = event.shiftKey ? 10 : 1;
		// setMark clamps Home and End to the other mark.
		const next =
			event.key === 'ArrowLeft'
				? current - step
				: event.key === 'ArrowRight'
					? current + step
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? durationFrames
							: null;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		setMark(edge, next);
	}

	function handleSourceMouseEnter(): void {
		sourceHoverStore.setHovered(true);
	}
	function handleSourceMouseLeave(): void {
		sourceHoverStore.setHovered(false);
	}
	function handleSourceFocusIn(event: FocusEvent): void {
		if (event.target instanceof Node && monitorElement?.contains(event.target)) {
			sourceHoverStore.setFocused(true);
		}
	}
	function handleSourceFocusOut(event: FocusEvent): void {
		if (!(event.relatedTarget instanceof Node) || !monitorElement?.contains(event.relatedTarget)) {
			sourceHoverStore.setFocused(false);
		}
	}

	function formatTimecode(frame: number): string {
		return formatTimelinePreviewTimecode(frame, sourceFps);
	}

	function clampFrame(frame: number): number {
		return Math.max(0, Math.min(Math.round(frame), durationFrames - 1));
	}

	// Paused scrubs keep one seek in flight and land on the latest frame.
	let scrubber: ReturnType<typeof createVideoScrubber> | null = null;
	$effect(() => {
		const element = mediaElement;
		if (!element) return;
		const next = createVideoScrubber(element);
		scrubber = next;
		return () => {
			next.destroy();
			if (scrubber === next) scrubber = null;
		};
	});

	function seek(frame: number, updateMedia = true): void {
		currentFrame = clampFrame(frame);
		if (updateMedia && mediaElement) {
			const time = currentFrame / sourceFps;
			if (playing || !scrubber) {
				scrubber?.cancel();
				if (Math.abs(mediaElement.currentTime - time) > 0.01) mediaElement.currentTime = time;
			} else if (Math.abs(mediaElement.currentTime - time) > 0.01 || scrubber.pending) {
				scrubber.seek(time);
			}
			if (proxyAudioElement && Math.abs(proxyAudioElement.currentTime - time) > 0.04) {
				proxyAudioElement.currentTime = time;
			}
		}
		if (playing && needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
	}

	function stopCustomAudio(): void {
		if (!customAudioSource) return;
		try {
			customAudioSource.stop();
		} catch {
			// The source may finish between the guard and stop call.
		}
		customAudioSource.disconnect();
		customAudioSource = null;
	}

	function startCustomAudio(offsetSeconds: number): void {
		const buffer = customAudioBuffer;
		if (!buffer || offsetSeconds >= buffer.duration) return;
		stopCustomAudio();
		const context = previewAudioContext();
		const source = context.createBufferSource();
		source.buffer = buffer;
		source.playbackRate.value = getShuttleMediaPlaybackRate(1, Math.abs(sourcePlaybackRate));
		source.connect(context.destination);
		customAudioSource = source;
		customAudioStartedOffset = offsetSeconds;
		void context.resume().then(() => {
			if (customAudioSource !== source) return;
			customAudioStartedAt = context.currentTime;
			source.start(0, offsetSeconds);
		});
	}

	function pause(): void {
		playing = false;
		sourcePlaybackRate = 1;
		sourceShuttleActive = false;
		cancelAnimationFrame(animationFrame);
		if (mediaElement) mediaElement.playbackRate = 1;
		if (proxyAudioElement) proxyAudioElement.playbackRate = 1;
		mediaElement?.pause();
		proxyAudioElement?.pause();
		stopCustomAudio();
	}

	function customPlaybackFrame(now: number): void {
		if (!playing) return;
		const next =
			playbackStartFrame + ((now - playbackStartedAt) / 1000) * sourceFps * sourcePlaybackRate;
		if (sourcePlaybackRate > 0 && next >= outPoint) {
			seek(outPoint - 1, false);
			pause();
			return;
		}
		if (sourcePlaybackRate < 0 && next < inPoint) {
			seek(inPoint, false);
			pause();
			return;
		}
		seek(next, false);
		animationFrame = requestAnimationFrame(customPlaybackFrame);
	}

	function shuttleForward(): void {
		const nextRate = playing ? getNextShuttleRate(sourcePlaybackRate, 1) : 1;
		if (nextRate > 0 && mediaElement && !needsCustomAudio) {
			const mediaRate = getShuttleMediaPlaybackRate(1, Math.abs(nextRate));
			mediaElement.playbackRate = mediaRate;
			if (proxyAudioElement) proxyAudioElement.playbackRate = mediaRate;
		}
		if (currentFrame < inPoint || currentFrame >= outPoint - 1) seek(inPoint, false);
		playing = true;
		sourcePlaybackRate = nextRate;
		sourceShuttleActive = true;
		if (nextRate < 0) {
			mediaElement?.pause();
			proxyAudioElement?.pause();
			stopCustomAudio();
			playbackStartFrame = currentFrame;
			playbackStartedAt = performance.now();
			cancelAnimationFrame(animationFrame);
			animationFrame = requestAnimationFrame(customPlaybackFrame);
		} else if (mediaElement && !(kind === 'audio' && (!hasAudio || needsCustomAudio))) {
			void Promise.all([
				mediaElement.play(),
				needsCustomAudio
					? Promise.resolve()
					: (proxyAudioElement?.play().catch(() => undefined) ?? Promise.resolve())
			])
				.then(() => {
					if (needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
				})
				.catch(() => {
					playing = false;
					sourcePlaybackRate = 1;
					sourceShuttleActive = false;
				});
			if (needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
		} else {
			playbackStartFrame = currentFrame;
			playbackStartedAt = performance.now();
			if (needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
			cancelAnimationFrame(animationFrame);
			animationFrame = requestAnimationFrame(customPlaybackFrame);
		}
	}

	function shuttleReverse(): void {
		const nextRate = playing ? getNextShuttleRate(sourcePlaybackRate, -1) : -1;
		sourcePlaybackRate = nextRate;
		sourceShuttleActive = true;
		playing = true;
		if (mediaElement) mediaElement.pause();
		if (proxyAudioElement) proxyAudioElement.pause();
		stopCustomAudio();
		if (currentFrame <= inPoint || currentFrame > outPoint) seek(outPoint - 1, false);
		playbackStartFrame = currentFrame;
		playbackStartedAt = performance.now();
		cancelAnimationFrame(animationFrame);
		animationFrame = requestAnimationFrame(customPlaybackFrame);
	}

	async function togglePlayback(): Promise<void> {
		if (playing) {
			pause();
			return;
		}
		if (currentFrame < inPoint || currentFrame >= outPoint - 1) seek(inPoint);
		playing = true;
		sourcePlaybackRate = 1;
		sourceShuttleActive = false;
		if (mediaElement && !(kind === 'audio' && (!hasAudio || needsCustomAudio))) {
			try {
				mediaElement.playbackRate = 1;
				if (proxyAudioElement) proxyAudioElement.playbackRate = 1;
				await Promise.all([
					mediaElement.play(),
					needsCustomAudio
						? Promise.resolve()
						: (proxyAudioElement?.play().catch(() => undefined) ?? Promise.resolve())
				]);
				if (needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
			} catch {
				playing = false;
				sourcePlaybackRate = 1;
				sourceShuttleActive = false;
			}
			return;
		}
		playbackStartFrame = currentFrame;
		playbackStartedAt = performance.now();
		if (needsCustomAudio) startCustomAudio(currentFrame / sourceFps);
		animationFrame = requestAnimationFrame(customPlaybackFrame);
	}

	function replayMarkedRange(): void {
		if (!marksActive) return;
		pause();
		seek(inPoint);
		void togglePlayback();
	}

	function updateFromMedia(): void {
		if (!mediaElement) return;
		const next = clampFrame(mediaElement.currentTime * sourceFps);
		if (
			proxyAudioElement &&
			Math.abs(proxyAudioElement.currentTime - mediaElement.currentTime) > 0.08
		) {
			proxyAudioElement.currentTime = mediaElement.currentTime;
		}
		if (needsCustomAudio && playing && customAudioSource) {
			const context = previewAudioContext();
			const actual = customAudioStartedOffset + context.currentTime - customAudioStartedAt;
			if (Math.abs(actual - mediaElement.currentTime) > 0.08) {
				startCustomAudio(mediaElement.currentTime);
			}
		}
		if (playing && next >= outPoint) {
			seek(outPoint - 1);
			pause();
			return;
		}
		currentFrame = next;
	}

	function markIn(): void {
		inPoint = Math.min(currentFrame, durationFrames - 1);
		if (inPoint >= outPoint) outPoint = inPoint + 1;
		marksActive = true;
	}

	function markOut(): void {
		outPoint = Math.min(durationFrames, currentFrame + 1);
		if (outPoint <= inPoint) inPoint = outPoint - 1;
		marksActive = true;
	}

	function clearMarks(): void {
		inPoint = 0;
		outPoint = durationFrames;
		marksActive = false;
	}

	function moveRange(delta: number): void {
		const length = rangeDragStartOut - rangeDragStartIn;
		const nextIn = Math.max(0, Math.min(durationFrames - length, rangeDragStartIn + delta));
		inPoint = Math.round(nextIn);
		outPoint = inPoint + length;
		seek(inPoint);
	}

	function startRangeDrag(event: PointerEvent): void {
		if (!(event.currentTarget instanceof HTMLButtonElement)) return;
		rangeDragStartX = event.clientX;
		rangeDragStartIn = inPoint;
		rangeDragStartOut = outPoint;
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	function dragRange(event: PointerEvent): void {
		if (!(event.currentTarget instanceof HTMLButtonElement)) return;
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		const width = stripElement?.clientWidth ?? 0;
		if (width <= 0) return;
		moveRange(((event.clientX - rangeDragStartX) / width) * durationFrames);
	}

	function handleRangeKeydown(event: KeyboardEvent): void {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		rangeDragStartIn = inPoint;
		rangeDragStartOut = outPoint;
		moveRange(event.key === 'ArrowLeft' ? -1 : 1);
		event.preventDefault();
	}

	function edit(mode: 'insert' | 'overwrite' | 'append'): void {
		if (!media) return;
		try {
			editorSession.pausePlayback();
			const result = applySourceEdit({
				media,
				inFrame: inPoint,
				outFrame: outPoint,
				insertFrame: mode === 'append' ? timelineStore.maxItemEndFrame : timelineStore.currentFrame,
				videoEnabled,
				audioEnabled,
				videoTarget,
				audioTarget,
				mode: mode === 'append' ? 'insert' : mode
			});
			oninserted(result.itemIds);
			onedit();
			showToast(
				mode === 'overwrite'
					? marksActive
						? m.video_editor_source_overwritten()
						: m.video_editor_source_overwritten_clip()
					: marksActive
						? m.video_editor_source_inserted()
						: m.video_editor_source_inserted_clip(),
				'success'
			);
		} catch (error) {
			showToast(
				error instanceof SourceEditError
					? sourceEditErrorMessage(error)
					: toUserMessage(error, m.video_editor_source_edit_failed()),
				'error'
			);
		}
	}

	function runRangeAction(): void {
		if (!rangeAction) return;
		editorSession.pausePlayback();
		pause();
		rangeAction.run({ start: inPoint / sourceFps, end: outPoint / sourceFps });
		clearMarks();
	}

	function sourceEditErrorMessage(error: SourceEditError): string {
		if (error.code === 'target-locked') return m.video_editor_source_target_locked();
		if (error.code === 'target-invalid') return m.video_editor_source_target_invalid();
		if (error.code === 'no-patch') return m.video_editor_source_no_patch();
		return m.video_editor_source_edit_failed();
	}

	function sourceCommand(
		id: string,
		shortcut: EditorShortcutId,
		run: () => void,
		enabled?: () => true | string
	) {
		return defineEditorCommand({
			id: `source.${id}`,
			label: shortcutCommandLabels[shortcut],
			scope: 'source',
			shortcuts: [shortcut],
			phase: 'capture',
			// Letters stay live on the monitor's own controls while marking; its
			// scrubber and In and Out handles keep their arrow keys.
			enabled,
			run: () => {
				run();
				return { ok: true };
			}
		});
	}

	function seekPaused(frame: number): void {
		pause();
		seek(frame);
	}

	/** Quick trim's range list jumps the source to a range start. */
	export function seekToSeconds(seconds: number): void {
		seekPaused(Math.round(seconds * sourceFps));
	}

	// Playback, marks and frame steps act on the source while it is hovered or focused.
	const localCommands = [
		sourceCommand('togglePlayback', 'PLAY_PAUSE', () => void togglePlayback()),
		sourceCommand('pause', 'SHUTTLE_PAUSE', pause, () =>
			playing ? true : m.video_editor_command_reason_not_playing()
		),
		sourceCommand('shuttleForward', 'SHUTTLE_FORWARD', shuttleForward),
		sourceCommand('shuttleReverse', 'SHUTTLE_REVERSE', shuttleReverse),
		sourceCommand('clearMarks', 'CLEAR_IN_OUT', clearMarks),
		sourceCommand('markIn', 'MARK_IN', markIn),
		sourceCommand('markOut', 'MARK_OUT', markOut),
		sourceCommand('previousFrame', 'PREVIOUS_FRAME', () => seekPaused(currentFrame - 1)),
		sourceCommand('nextFrame', 'NEXT_FRAME', () => seekPaused(currentFrame + 1)),
		sourceCommand('start', 'GO_TO_START', () => seekPaused(0)),
		sourceCommand('end', 'GO_TO_END', () => seekPaused(durationFrames - 1))
	];
	// Insert and overwrite edits apply from anywhere while the source monitor is open.
	const editCommands = [
		// In Quick trim both edit keys keep or remove the marked range.
		sourceCommand('insert', 'INSERT_EDIT', () => (rangeAction ? runRangeAction() : edit('insert'))),
		sourceCommand('overwrite', 'OVERWRITE_EDIT', () =>
			rangeAction ? runRangeAction() : edit('overwrite')
		)
	];
</script>

{#snippet patchToggle(
	patch: { kind: 'video' | 'audio'; on: boolean; available: boolean; letter: string },
	props: Record<string, unknown>
)}
	<button
		{...props}
		type="button"
		class="patch-toggle"
		aria-pressed={patch.on && patch.available}
		disabled={!patch.available}
		aria-label={patch.kind === 'video'
			? m.video_editor_source_video()
			: m.video_editor_source_audio()}
		onclick={() => {
			if (patch.kind === 'video') videoEnabled = !videoEnabled;
			else audioEnabled = !audioEnabled;
		}}>{patch.letter}</button
	>
{/snippet}

<section
	bind:this={monitorElement}
	class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto border-e border-border bg-card"
	aria-label={m.video_editor_source_monitor()}
	data-source-monitor
	onmouseenter={handleSourceMouseEnter}
	onmouseleave={handleSourceMouseLeave}
	onfocusin={handleSourceFocusIn}
	onfocusout={handleSourceFocusOut}
>
	<header
		class="sticky top-0 z-10 flex h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-3 [@media(pointer:coarse)]:h-12"
	>
		<span class="text-xs font-medium text-muted-foreground">
			{m.video_editor_source_monitor()}
		</span>
		<Tip label={media?.fileName ?? m.video_editor_source_missing()}>
			{#snippet trigger(props)}
				<span {...props} class="min-w-0 flex-1 truncate text-xs text-foreground">
					{media?.fileName ?? m.video_editor_source_missing()}
				</span>
			{/snippet}
		</Tip>
		{#if !rangeAction}
			<Tip label={m.video_editor_source_close()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
						aria-label={m.video_editor_source_close()}
						onclick={onclose}
					>
						<ThemeIcon role="close" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
		{/if}
	</header>

	<div
		class="editor-protected-surface relative flex min-h-40 flex-1 items-center justify-center overflow-hidden bg-[var(--canvas-pasteboard)]"
		data-editor-protected="source-media"
	>
		{#if playing && sourceShuttleActive}
			<div class="absolute start-2 top-2 z-10">
				<ShuttleIndicator
					active={playing && sourceShuttleActive}
					playbackRate={sourcePlaybackRate}
				/>
			</div>
		{/if}
		{#if loadError}
			<p class="max-w-xs px-4 text-center text-xs text-destructive">{loadError}</p>
		{:else if !sourceUrl}
			<p class="text-xs text-[var(--editor-muted)]">
				{proxyProgress === null
					? m.video_editor_source_loading()
					: `${m.video_editor_proxy_preparing()} ${Math.round(proxyProgress * 100)}%`}
			</p>
		{:else if kind === 'video'}
			<!-- svelte-ignore a11y_media_has_caption -- source media may not include a caption track -->
			<video
				bind:this={mediaElement}
				src={sourceUrl}
				class="size-full object-contain"
				preload="auto"
				muted={needsCustomAudio}
				onended={pause}
				ontimeupdate={updateFromMedia}
			></video>
			{#if sourceAudioUrl && hasAudio}
				<!-- svelte-ignore a11y_media_has_caption -- hidden original audio accompanies the proxy -->
				<audio bind:this={proxyAudioElement} src={sourceAudioUrl} preload="auto"></audio>
			{/if}
		{:else if kind === 'audio'}
			<div class="flex size-full max-h-[360px] min-h-0 flex-col p-3 text-[var(--editor-muted)]">
				<div class="mb-2 flex items-center justify-center gap-2 text-xs">
					<ProtectedIcon icon="media-audio" class="size-4" />
					<span>{m.video_editor_source_audio_only()}</span>
				</div>
				{#if media}
					<div class="min-h-0 flex-1 overflow-hidden rounded border border-[var(--editor-border)]">
						<SourceAudioWaveform
							{media}
							durationSeconds={durationFrames / sourceFps}
							currentTimeSeconds={currentFrame / sourceFps}
							onseek={(seconds) => {
								pause();
								seek(seconds * sourceFps);
							}}
						/>
					</div>
				{/if}
				<audio
					bind:this={mediaElement}
					src={sourceUrl}
					preload="auto"
					muted={needsCustomAudio}
					onended={pause}
					ontimeupdate={updateFromMedia}
				></audio>
			</div>
		{:else if kind === 'image'}
			<img src={sourceUrl} alt="" class="size-full object-contain" />
		{:else}
			<canvas bind:this={lottieCanvas} class="size-full object-contain"></canvas>
		{/if}
	</div>

	<div class="shrink-0 space-y-2 border-t border-border p-2.5">
		<div class="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
			<Tip
				label={showFrames
					? m.video_editor_source_show_timecode()
					: m.video_editor_source_show_frames()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded bg-muted px-1.5 py-1 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
						onclick={() => (showFrames = !showFrames)}
						aria-label={showFrames
							? m.video_editor_source_show_timecode()
							: m.video_editor_source_show_frames()}
					>
						{displayPosition}
					</button>
				{/snippet}
			</Tip>
			<span class="text-muted-foreground/60">/</span>
			<span>{displayDuration}</span>
			<span class="ms-auto">{sourceFps.toFixed(sourceFps % 1 === 0 ? 0 : 2)} fps</span>
		</div>

		<div bind:this={stripElement} class="relative h-6">
			<div class="absolute inset-x-0 top-2 h-1 rounded-full bg-[var(--timeline-track)]"></div>
			{#each ranges as range (`${range.start}:${range.end}`)}
				<div
					class="absolute top-2 h-1 rounded-full bg-[var(--video-editor-accent)]"
					style={`left:${(range.start / Math.max(0.001, durationFrames / sourceFps)) * 100}%;width:${((range.end - range.start) / Math.max(0.001, durationFrames / sourceFps)) * 100}%`}
					data-kept-range
					aria-hidden="true"
				></div>
			{/each}
			{#if marksActive}
				<div
					class="pointer-events-none absolute top-1.5 h-2 rounded-full bg-[var(--timeline-selection)]"
					style={`left:${selectionLeft}%;width:${selectionWidth}%`}
					aria-hidden="true"
				></div>
				<!-- The move bar sits below the scrubber so clicks on the track always seek. -->
				<Tip label={m.video_editor_source_move_range()}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="absolute top-[1.1875rem] z-20 h-1.5 cursor-grab touch-none rounded-full bg-[var(--timeline-selection)] opacity-70 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--canvas-handle)] active:cursor-grabbing"
							style={`left:${selectionLeft}%;width:${selectionWidth}%`}
							aria-label={m.video_editor_source_move_range()}
							data-source-range-move
							onpointerdowncapture={startRangeDrag}
							onpointermovecapture={dragRange}
							onkeydown={handleRangeKeydown}
						></button>
					{/snippet}
				</Tip>
			{/if}
			<Slider
				class="source-scrubber absolute inset-x-0 top-0 z-10 h-5 w-full"
				min={0}
				max={durationFrames - 1}
				value={currentFrame}
				ariaLabel={m.video_editor_source_position()}
				trackClass="bg-transparent"
				rangeClass="bg-transparent"
				onValueChange={(value) => {
					pause();
					seek(value);
				}}
			/>
			{#if marksActive}
				{#each ['in', 'out'] as const as edge (edge)}
					{@const frame = edge === 'in' ? inPoint : outPoint}
					<Tip
						label={edge === 'in'
							? m.video_editor_source_in_point()
							: m.video_editor_source_out_point()}
						hint={formatTimecode(frame)}
					>
						{#snippet trigger(props)}
							<button
								{...mergeProps(props, {
									onpointerdown: (event: PointerEvent) => {
										event.stopPropagation();
										pause();
										if (event.currentTarget instanceof HTMLElement)
											event.currentTarget.setPointerCapture(event.pointerId);
									},
									onpointermove: (event: PointerEvent) => dragMark(event, edge),
									onkeydown: (event: KeyboardEvent) => markKeydown(event, edge)
								})}
								type="button"
								role="slider"
								class="absolute top-0 z-30 h-5 w-2.5 cursor-ew-resize touch-none border-y-2 border-[var(--timeline-selection)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)] {edge ===
								'in'
									? 'border-s-2'
									: '-translate-x-full border-e-2'}"
								style={`left:${(frame / durationFrames) * 100}%`}
								aria-label={edge === 'in'
									? m.video_editor_source_in_point()
									: m.video_editor_source_out_point()}
								aria-valuemin={edge === 'in' ? 0 : inPoint + 1}
								aria-valuemax={edge === 'in' ? outPoint - 1 : durationFrames}
								aria-valuenow={frame}
								aria-valuetext={formatTimecode(frame)}
								data-source-mark={edge}
							></button>
						{/snippet}
					</Tip>
				{/each}
			{/if}
		</div>

		<div class="flex flex-wrap items-center justify-center gap-1">
			<Tip
				label={m.video_editor_source_play_in_to_out()}
				hint={marksActive ? '' : m.video_editor_source_marks_needed()}
			>
				{#snippet trigger(props)}
					{#if marksActive}
						<button
							{...props}
							class="transport-button"
							type="button"
							aria-label={m.video_editor_source_play_in_to_out()}
							onclick={replayMarkedRange}
						>
							<ProtectedIcon icon="editor-loop" class="size-3.5" />
						</button>
					{:else}
						<!-- A disabled button gets no pointer events, so the wrapper opens the tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...props} class="inline-flex" tabindex="0">
							<button
								class="transport-button"
								type="button"
								disabled
								aria-label={m.video_editor_source_play_in_to_out()}
							>
								<ProtectedIcon icon="editor-loop" class="size-3.5" />
							</button>
						</span>
					{/if}
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_go_to_start()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.GO_TO_START)}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						class="transport-button"
						type="button"
						aria-label={m.video_editor_go_to_start()}
						onclick={() => seek(0)}
					>
						<ProtectedIcon icon="editor-skip-back" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_step_back()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.PREVIOUS_FRAME)}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						class="transport-button"
						type="button"
						aria-label={m.video_editor_step_back()}
						onclick={() => seek(currentFrame - 1)}
					>
						<ThemeIcon role="chevron-left" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={playing ? m.video_editor_pause() : m.video_editor_play()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.PLAY_PAUSE)}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						class="transport-button primary"
						type="button"
						aria-label={playing ? m.video_editor_pause() : m.video_editor_play()}
						onclick={() => void togglePlayback()}
					>
						{#if playing}<ProtectedIcon icon="pause" class="size-3.5" />{:else}<ProtectedIcon
								icon="play"
								class="size-3.5"
							/>{/if}
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_step_forward()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.NEXT_FRAME)}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						class="transport-button"
						type="button"
						aria-label={m.video_editor_step_forward()}
						onclick={() => seek(currentFrame + 1)}
					>
						<ThemeIcon role="chevron-right" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_shortcuts_command_go_to_end()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.GO_TO_END)}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						class="transport-button"
						type="button"
						aria-label={m.video_editor_shortcuts_command_go_to_end()}
						onclick={() => seek(durationFrames - 1)}
					>
						<ProtectedIcon icon="editor-skip-forward" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_mark_in()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.MARK_IN)}
			>
				{#snippet trigger(props)}
					<button {...props} class="mark-button" type="button" onclick={markIn}
						>{m.video_editor_mark_in()}</button
					>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_mark_out()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.MARK_OUT)}
			>
				{#snippet trigger(props)}
					<button {...props} class="mark-button" type="button" onclick={markOut}
						>{m.video_editor_mark_out()}</button
					>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_source_clear_marks()}
				shortcut={formatShortcutBinding(keyboardShortcuts.bindings.CLEAR_IN_OUT)}
			>
				{#snippet trigger(props)}
					<button {...props} class="mark-button" type="button" onclick={clearMarks}
						>{m.video_editor_source_clear_marks()}</button
					>
				{/snippet}
			</Tip>
		</div>

		{#if rangeAction}
			<Button
				size="sm"
				variant="outline"
				class="w-full [@media(pointer:coarse)]:min-h-11"
				disabled={!marksActive}
				data-quick-trim-action={rangeAction.mode}
				onclick={runRangeAction}
			>
				{rangeAction.mode === 'keep'
					? m.video_editor_quick_trim_add_keep()
					: m.video_editor_quick_trim_add_remove()}
			</Button>
		{:else}
			<div
				class="flex flex-wrap items-center gap-1.5"
				role="group"
				aria-label={m.video_editor_source_patches()}
			>
				{#each [{ kind: 'video', on: videoEnabled, available: hasVideo, letter: 'V' }, { kind: 'audio', on: audioEnabled, available: hasAudio, letter: 'A' }] as const as patch (patch.kind)}
					{@const target = patch.kind === 'video' ? videoTarget : audioTarget}
					<div class="patch-chip" class:off={!patch.on || !patch.available}>
						<Tip
							label={patch.kind === 'video'
								? m.video_editor_source_video()
								: m.video_editor_source_audio()}
							hint={patch.available
								? m.video_editor_source_patch_hint()
								: patch.kind === 'video'
									? m.video_editor_source_no_video()
									: m.video_editor_source_no_audio()}
						>
							{#snippet trigger(props)}
								{#if patch.available}
									{@render patchToggle(patch, props)}
								{:else}
									<!-- A disabled button gets no pointer events, so the wrapper opens the tooltip. -->
									<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
									<span {...props} class="inline-flex" tabindex="0">
										{@render patchToggle(patch, {})}
									</span>
								{/if}
							{/snippet}
						</Tip>
						<DropdownMenu.Root>
							<DropdownMenu.Trigger disabled={!patch.on || !patch.available}>
								{#snippet child({ props })}
									<button
										{...props}
										type="button"
										class="patch-target"
										aria-label={patch.kind === 'video'
											? m.video_editor_source_video_target()
											: m.video_editor_source_audio_target()}
									>
										<span aria-hidden="true">→</span>
										{patchLabel(patch.kind, target)}
										<ThemeIcon role="chevron-down" class="size-3" />
									</button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Content class="video-editor-theme w-52" align="start">
								{#each patchOptions(patch.kind) as option (option.id)}
									<DropdownMenu.CheckboxItem
										checked={target === 'auto' &&
											trackTargets.resolve(timelineStore.tracks, patch.kind) === option.id}
										onCheckedChange={() => {
											trackTargets.set(patch.kind, option.id);
											if (patch.kind === 'video') videoTarget = 'auto';
											else audioTarget = 'auto';
										}}
									>
										<span class="font-mono text-[10px] font-semibold">{option.badge}</span>
										<span class="truncate">{option.name}</span>
									</DropdownMenu.CheckboxItem>
								{/each}
								<DropdownMenu.Separator />
								<DropdownMenu.CheckboxItem
									checked={target === 'create'}
									onCheckedChange={() => {
										if (patch.kind === 'video') videoTarget = 'create';
										else audioTarget = 'create';
									}}
								>
									{m.video_editor_source_target_create()}
								</DropdownMenu.CheckboxItem>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
					</div>
				{/each}
			</div>

			<div class="grid grid-cols-2 gap-2">
				<Button
					multiline
					size="xs"
					variant="outline"
					class="col-span-2 h-auto min-h-8 py-1 whitespace-normal [@media(pointer:coarse)]:min-h-11"
					disabled={!videoEnabled && !audioEnabled}
					onclick={() => edit('append')}
				>
					{m.video_editor_add_sequence_end()}
				</Button>
				<button
					class="edit-button"
					type="button"
					disabled={!videoEnabled && !audioEnabled}
					onclick={() => edit('insert')}
				>
					<span>{m.video_editor_source_insert()}</span><kbd
						>{formatShortcutBinding(keyboardShortcuts.bindings.INSERT_EDIT)}</kbd
					>
				</button>
				<button
					class="edit-button"
					type="button"
					disabled={!videoEnabled && !audioEnabled}
					onclick={() => edit('overwrite')}
				>
					<span>{m.video_editor_source_overwrite()}</span><kbd
						>{formatShortcutBinding(keyboardShortcuts.bindings.OVERWRITE_EDIT)}</kbd
					>
				</button>
			</div>
		{/if}
	</div>
</section>

<style>
	:global(.source-scrubber [data-slot='slider-thumb']) {
		border: 0;
		background: transparent;
		box-shadow: none;
		cursor: ew-resize;
	}
	:global(.source-scrubber [data-slot='slider-thumb'])::after {
		display: block;
		width: 2px;
		height: 18px;
		border: 0;
		border-radius: 1px;
		background: var(--timeline-playhead);
		box-shadow: 0 0 0 1px var(--canvas-pasteboard);
	}
	.transport-button,
	.mark-button,
	.edit-button {
		border-radius: 0.3rem;
		color: var(--action-ordinary-foreground);
		background: var(--action-ordinary);
	}
	.transport-button {
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
	}
	.transport-button.primary {
		color: var(--action-primary-foreground);
		background: var(--action-primary);
	}
	.transport-button:disabled {
		opacity: 0.4;
	}
	.mark-button {
		padding: 0.38rem 0.48rem;
		font-size: 0.625rem;
	}
	.transport-button:hover,
	.mark-button:hover,
	.edit-button:hover:not(:disabled) {
		color: var(--foreground);
		background: var(--action-ordinary-hover);
	}
	.transport-button:focus-visible,
	.mark-button:focus-visible,
	.edit-button:focus-visible,
	.patch-toggle:focus-visible,
	.patch-target:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	.patch-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.125rem;
		border-radius: 0.35rem;
		background: var(--muted);
		padding: 0.125rem;
		font-size: 0.6875rem;
	}
	.patch-chip.off {
		opacity: 0.55;
	}
	.patch-toggle {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 0.25rem;
		font-weight: 700;
		color: var(--muted-foreground);
	}
	.patch-toggle[aria-pressed='true'] {
		color: var(--action-primary-foreground);
		background: var(--action-primary);
	}
	.patch-target {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		height: 1.5rem;
		padding-inline: 0.375rem;
		border-radius: 0.25rem;
		font-family: var(--font-mono, monospace);
		font-weight: 600;
		color: var(--foreground);
	}
	.patch-target:hover:not(:disabled),
	.patch-toggle:hover:not(:disabled) {
		background: var(--action-ordinary-hover);
	}
	.patch-target:disabled {
		color: var(--muted-foreground);
	}
	.edit-button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.45rem 0.6rem;
		font-size: 0.6875rem;
		font-weight: 600;
	}
	.edit-button:disabled {
		opacity: 0.45;
	}
	.edit-button kbd {
		font: inherit;
		color: var(--muted-foreground);
	}
</style>
