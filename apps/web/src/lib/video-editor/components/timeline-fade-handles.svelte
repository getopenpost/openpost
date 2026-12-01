<script module lang="ts">
	/**
	 * Pure keyboard map for fade duration handles so the WAI-ARIA slider
	 * contract (arrows one frame / ten with shift, PageUp/PageDown one second,
	 * Home/End no-fade / max-fade) is unit-testable without the timeline store.
	 * Returns null for unhandled keys so the caller can ignore them without
	 * side effects. Clamping stays with commitFade.
	 */
	export function nextFadeKeyboardSeconds(
		currentSeconds: number,
		key: string,
		shiftKey: boolean,
		fps: number,
		maxSeconds: number,
		handle: 'in' | 'out'
	): number | null {
		const stepFrames = shiftKey ? 10 : 1;
		const stepSeconds = fps > 0 ? stepFrames / fps : 0.033;
		const pageSeconds = fps > 0 ? 1 : stepSeconds * 10;
		// Fade-in grows to the right, fade-out to the left: one sign keeps the
		// ArrowLeft/ArrowRight branches free of nested conditionals.
		const lateralSign = handle === 'in' ? 1 : -1;
		switch (key) {
			case 'ArrowLeft':
				return currentSeconds - lateralSign * stepSeconds;
			case 'ArrowRight':
				return currentSeconds + lateralSign * stepSeconds;
			case 'ArrowUp':
				return currentSeconds + stepSeconds;
			case 'ArrowDown':
				return currentSeconds - stepSeconds;
			case 'PageUp':
				return currentSeconds + pageSeconds;
			case 'PageDown':
				return currentSeconds - pageSeconds;
			case 'Home':
				return 0;
			case 'End':
				return Math.max(0, maxSeconds);
			default:
				return null;
		}
	}

	/**
	 * Pure keyboard map for audio fade curve dots. Arrows nudge curve/bias,
	 * PageUp/PageDown move ten arrow steps, Home resets, End pins to full.
	 * Returns null for unhandled keys. Clamping stays with commitCurve.
	 */
	export function nextCurveKeyboard(
		curve: number,
		curveX: number,
		key: string,
		shiftKey: boolean,
		defaultCurveX: number
	): { curve: number; curveX: number } | null {
		const curveStep = shiftKey ? 0.1 : 0.05;
		const biasStep = shiftKey ? 0.04 : 0.02;
		if (key === 'ArrowLeft') return { curve, curveX: curveX - biasStep };
		if (key === 'ArrowRight') return { curve, curveX: curveX + biasStep };
		if (key === 'ArrowUp') return { curve: curve + curveStep, curveX };
		if (key === 'ArrowDown') return { curve: curve - curveStep, curveX };
		if (key === 'PageUp') return { curve: curve + curveStep * 10, curveX };
		if (key === 'PageDown') return { curve: curve - curveStep * 10, curveX };
		if (key === 'Home') return { curve: 0, curveX: defaultCurveX };
		if (key === 'End') return { curve: 1, curveX: 0.96 };
		return null;
	}
</script>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import { mergeProps } from 'bits-ui';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		captureSnapshot,
		snapshotsEqual
	} from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
	import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import {
		AUDIO_FADE_CURVE_X_DEFAULT,
		clampAudioFadeCurve,
		clampAudioFadeCurveX,
		clampFadeSeconds,
		fadeRatio,
		fadeSecondsFromOffset,
		getAudioFadeCurveControlPoint,
		getAudioFadeCurveFromOffset,
		getAudioFadeCurvePath,
		supportsAudioFade,
		supportsVisualFade,
		type CurveBias,
		type FadeHandle
	} from '#lib/video-editor/timeline/fade-handles.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import TimelineFloatingReadout from './timeline-floating-readout.svelte';

	let {
		item,
		selected = false,
		trackLocked = false,
		activeEditTool = null,
		onedit = () => {}
	}: {
		item: TimelineItem;
		selected?: boolean;
		trackLocked?: boolean;
		activeEditTool?: string | null;
		onedit?: () => void;
	} = $props();

	let container: HTMLDivElement | null = $state(null);
	let fadeInHandle: HTMLButtonElement | null = $state.raw(null);
	let fadeOutHandle: HTMLButtonElement | null = $state.raw(null);
	let curveInHandle: HTMLButtonElement | null = $state.raw(null);
	let curveOutHandle: HTMLButtonElement | null = $state.raw(null);
	let hoveredFade: FadeHandle | null = $state(null);
	let hoveredCurve: FadeHandle | null = $state(null);
	let editing: FadeHandle | null = $state(null);
	let curveEditing: FadeHandle | null = $state(null);

	let fadeDrag: {
		handle: FadeHandle;
		pointerId: number;
		startClientX: number;
		committed: boolean;
		beforeSnapshot: ReturnType<typeof captureSnapshot>;
		beforeItem: TimelineItem;
		target: HTMLElement;
	} | null = $state.raw(null);

	let curveDrag: {
		handle: FadeHandle;
		pointerId: number;
		beforeSnapshot: ReturnType<typeof captureSnapshot>;
		beforeItem: TimelineItem;
		target: HTMLElement;
	} | null = $state.raw(null);

	const isAudio = $derived(supportsAudioFade(item));
	const isVisual = $derived(supportsVisualFade(item));
	const fps = $derived(timelineStore.fps);
	const liveItem = $derived(timelineStore.itemById.get(item.id) ?? item);
	const duration = $derived(liveItem.durationInFrames);

	const audioFadeIn = $derived(liveItem.type === 'audio' ? (liveItem.audioFadeIn ?? 0) : 0);
	const audioFadeOut = $derived(liveItem.type === 'audio' ? (liveItem.audioFadeOut ?? 0) : 0);
	const audioFadeInCurve = $derived(
		liveItem.type === 'audio' ? (liveItem.audioFadeInCurve ?? 0) : 0
	);
	const audioFadeOutCurve = $derived(
		liveItem.type === 'audio' ? (liveItem.audioFadeOutCurve ?? 0) : 0
	);
	const audioFadeInCurveX = $derived(
		liveItem.type === 'audio'
			? (liveItem.audioFadeInCurveX ?? AUDIO_FADE_CURVE_X_DEFAULT)
			: AUDIO_FADE_CURVE_X_DEFAULT
	);
	const audioFadeOutCurveX = $derived(
		liveItem.type === 'audio'
			? (liveItem.audioFadeOutCurveX ?? AUDIO_FADE_CURVE_X_DEFAULT)
			: AUDIO_FADE_CURVE_X_DEFAULT
	);
	const visualFadeIn = $derived(
		liveItem.type === 'video' || liveItem.type === 'composition' ? (liveItem.fadeIn ?? 0) : 0
	);
	const visualFadeOut = $derived(
		liveItem.type === 'video' || liveItem.type === 'composition' ? (liveItem.fadeOut ?? 0) : 0
	);

	const fadeIn = $derived(
		Math.max(
			0,
			(isAudio ? audioFadeIn : visualFadeIn) -
				(isAudio ? (liveItem.audioFadeOffsets?.in ?? 0) : (liveItem.videoFadeOffsets?.in ?? 0))
		)
	);
	const fadeOut = $derived(
		Math.max(
			0,
			(isAudio ? audioFadeOut : visualFadeOut) -
				(isAudio ? (liveItem.audioFadeOffsets?.out ?? 0) : (liveItem.videoFadeOffsets?.out ?? 0))
		)
	);

	const fadeInRatio = $derived(fadeRatio(fadeIn, fps, duration));
	const fadeOutRatio = $derived(fadeRatio(fadeOut, fps, duration));
	const fadeInPercent = $derived(fadeInRatio * 100);
	const fadeOutPercent = $derived(fadeOutRatio * 100);
	const fadeOutLeft = $derived(100 - fadeOutPercent);

	const FADE_VIEWBOX_WIDTH = 1000;
	const FADE_VIEWBOX_HEIGHT = 100;

	const audioFadeInViewboxWidth = $derived(fadeInRatio * FADE_VIEWBOX_WIDTH);
	const audioFadeOutViewboxWidth = $derived(fadeOutRatio * FADE_VIEWBOX_WIDTH);
	const videoFadeInViewboxWidth = $derived(fadeInRatio * FADE_VIEWBOX_WIDTH);
	const videoFadeOutViewboxWidth = $derived(fadeOutRatio * FADE_VIEWBOX_WIDTH);

	const audioFadeInCurvePath = $derived(
		isAudio
			? getAudioFadeCurvePath({
					handle: 'in',
					progressStart: audioFadeIn > 0 ? (liveItem.audioFadeOffsets?.in ?? 0) / audioFadeIn : 0,
					progressEnd:
						audioFadeIn > 0
							? Math.min(1, ((liveItem.audioFadeOffsets?.in ?? 0) + duration / fps) / audioFadeIn)
							: 1,

					fadePixels: audioFadeInViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: audioFadeInCurve,
					curveX: audioFadeInCurveX
				})
			: ''
	);
	const audioFadeOutCurvePath = $derived(
		isAudio
			? getAudioFadeCurvePath({
					handle: 'out',
					progressStart:
						audioFadeOut > 0
							? Math.max(
									0,
									1 - ((liveItem.audioFadeOffsets?.out ?? 0) + duration / fps) / audioFadeOut
								)
							: 0,
					progressEnd:
						audioFadeOut > 0 ? 1 - (liveItem.audioFadeOffsets?.out ?? 0) / audioFadeOut : 1,

					fadePixels: audioFadeOutViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: audioFadeOutCurve,
					curveX: audioFadeOutCurveX
				})
			: ''
	);
	const videoFadeInPath = $derived(
		isVisual
			? getAudioFadeCurvePath({
					handle: 'in',
					progressStart: visualFadeIn > 0 ? (liveItem.videoFadeOffsets?.in ?? 0) / visualFadeIn : 0,
					progressEnd:
						visualFadeIn > 0
							? Math.min(1, ((liveItem.videoFadeOffsets?.in ?? 0) + duration / fps) / visualFadeIn)
							: 1,

					fadePixels: videoFadeInViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: 0,
					curveX: AUDIO_FADE_CURVE_X_DEFAULT
				})
			: ''
	);
	const videoFadeOutPath = $derived(
		isVisual
			? getAudioFadeCurvePath({
					handle: 'out',
					progressStart:
						visualFadeOut > 0
							? Math.max(
									0,
									1 - ((liveItem.videoFadeOffsets?.out ?? 0) + duration / fps) / visualFadeOut
								)
							: 0,
					progressEnd:
						visualFadeOut > 0 ? 1 - (liveItem.videoFadeOffsets?.out ?? 0) / visualFadeOut : 1,

					fadePixels: videoFadeOutViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: 0,
					curveX: AUDIO_FADE_CURVE_X_DEFAULT
				})
			: ''
	);

	const audioFadeInCurvePoint = $derived(
		isAudio && fadeInRatio > 0
			? getAudioFadeCurveControlPoint({
					handle: 'in',
					fadePixels: audioFadeInViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: audioFadeInCurve,
					curveX: audioFadeInCurveX,
					progressStart: audioFadeIn > 0 ? (liveItem.audioFadeOffsets?.in ?? 0) / audioFadeIn : 0,
					progressEnd:
						audioFadeIn > 0
							? Math.min(1, ((liveItem.audioFadeOffsets?.in ?? 0) + duration / fps) / audioFadeIn)
							: 1
				})
			: null
	);
	const audioFadeOutCurvePoint = $derived(
		isAudio && fadeOutRatio > 0
			? getAudioFadeCurveControlPoint({
					handle: 'out',
					fadePixels: audioFadeOutViewboxWidth,
					clipWidthPixels: FADE_VIEWBOX_WIDTH,
					curve: audioFadeOutCurve,
					curveX: audioFadeOutCurveX,
					progressStart:
						audioFadeOut > 0
							? Math.max(
									0,
									1 - ((liveItem.audioFadeOffsets?.out ?? 0) + duration / fps) / audioFadeOut
								)
							: 0,
					progressEnd:
						audioFadeOut > 0 ? 1 - (liveItem.audioFadeOffsets?.out ?? 0) / audioFadeOut : 1
				})
			: null
	);

	const canInteract = $derived(selected && !trackLocked && activeEditTool === null);
	const isAnyEditing = $derived(editing !== null || curveEditing !== null);
	const densityVisibilityClass = $derived(
		isAnyEditing
			? 'opacity-100'
			: 'opacity-0 @min-[44px]:opacity-40 @min-[64px]:opacity-100 group-focus-within/timeline-item:opacity-100'
	);
	const densityPointerClass = $derived(canInteract ? 'pointer-events-auto' : 'pointer-events-none');

	const keyboardHelp = $derived(m.video_editor_fade_handle_keyboard());
	const curveKeyboardHelpId = $derived(
		`audio-fade-curve-help-${item.id.replace(/[^A-Za-z0-9_-]/g, '-')}`
	);
	const readoutCurve = $derived(curveEditing ?? hoveredCurve);
	const readoutFade = $derived(editing ?? hoveredFade);
	const readoutHandle = $derived.by(() => {
		if (readoutCurve === 'in') return curveInHandle;
		if (readoutCurve === 'out') return curveOutHandle;
		if (readoutFade === 'in') return fadeInHandle;
		if (readoutFade === 'out') return fadeOutHandle;
		return null;
	});
	const readoutText = $derived.by(() => {
		if (readoutCurve === 'in') {
			return m.video_editor_audio_fade_curve_value({
				curve: audioFadeInCurve.toFixed(2),
				bias: audioFadeInCurveX.toFixed(2)
			});
		}
		if (readoutCurve === 'out') {
			return m.video_editor_audio_fade_curve_value({
				curve: audioFadeOutCurve.toFixed(2),
				bias: audioFadeOutCurveX.toFixed(2)
			});
		}
		if (readoutFade === 'in') {
			return m.video_editor_fade_in_readout({ seconds: fadeIn.toFixed(2) });
		}
		if (readoutFade === 'out') {
			return m.video_editor_fade_out_readout({ seconds: fadeOut.toFixed(2) });
		}
		return '';
	});
	const readoutKey = $derived(
		`${readoutCurve ?? ''}:${readoutFade ?? ''}:${fadeIn}:${fadeOut}:${audioFadeInCurve}:${audioFadeOutCurve}:${audioFadeInCurveX}:${audioFadeOutCurveX}`
	);

	function commitFade(handle: FadeHandle, nextSeconds: number): void {
		const clamped = clampFadeSeconds(nextSeconds, duration, fps);
		if (isAudio) {
			const patch: Partial<TimelineItem> = {};
			if (handle === 'in') patch.audioFadeIn = clamped;
			else patch.audioFadeOut = clamped;
			timelineStore._updateItems([{ id: item.id, patch }]);
		} else if (isVisual) {
			const patch: Partial<TimelineItem> = {};
			if (handle === 'in') patch.fadeIn = clamped;
			else patch.fadeOut = clamped;
			timelineStore._updateItems([{ id: item.id, patch }]);
		}
	}

	function computeFadeSeconds(clientX: number, handle: FadeHandle): number {
		if (!container) return handle === 'in' ? fadeIn : fadeOut;
		const rect = container.getBoundingClientRect();
		if (rect.width <= 0) return handle === 'in' ? fadeIn : fadeOut;
		const offset = clientX - rect.left;
		const raw = fadeSecondsFromOffset({
			handle,
			clipWidthPixels: rect.width,
			pointerOffsetPixels: offset,
			fps,
			maxDurationFrames: duration
		});
		return clampFadeSeconds(raw, duration, fps);
	}

	function cleanupFadeDrag(): void {
		if (!fadeDrag) return;
		const completed = fadeDrag;
		fadeDrag = null;
		editing = null;
		window.removeEventListener('pointermove', onFadePointerMove);
		window.removeEventListener('pointerup', onFadePointerUp);
		window.removeEventListener('pointercancel', onFadePointerCancel);
		window.removeEventListener('keydown', onFadeKeyEscape);
		completed.target.removeEventListener('lostpointercapture', onFadeLostCapture);
		try {
			if (completed.target.hasPointerCapture(completed.pointerId))
				completed.target.releasePointerCapture(completed.pointerId);
		} catch {
			// synthetic events may not support capture
		}
	}

	function restoreFade(handle: FadeHandle, beforeItem: TimelineItem): void {
		const patch: Partial<TimelineItem> = {
			audioFadeOffsets: beforeItem.audioFadeOffsets,
			videoFadeOffsets: beforeItem.videoFadeOffsets
		};
		if (isAudio) {
			if (handle === 'in') patch.audioFadeIn = beforeItem.audioFadeIn;
			else patch.audioFadeOut = beforeItem.audioFadeOut;
		} else if (isVisual) {
			if (handle === 'in') patch.fadeIn = beforeItem.fadeIn;
			else patch.fadeOut = beforeItem.fadeOut;
		}
		timelineStore._updateItems([{ id: item.id, patch }]);
	}

	function onFadePointerMove(event: PointerEvent): void {
		if (!fadeDrag || event.pointerId !== fadeDrag.pointerId) return;
		if (!fadeDrag.committed) {
			if (Math.abs(event.clientX - fadeDrag.startClientX) <= FADE_DRAG_THRESHOLD_PIXELS) return;
			fadeDrag.committed = true;
		}
		const next = computeFadeSeconds(event.clientX, fadeDrag.handle);
		commitFade(fadeDrag.handle, next);
	}

	function finishFadeDrag(cancelled: boolean): void {
		if (!fadeDrag) return;
		const before = fadeDrag.beforeSnapshot;
		const beforeItem = fadeDrag.beforeItem;
		const handle = fadeDrag.handle;
		cleanupFadeDrag();
		if (cancelled) {
			restoreFade(handle, beforeItem);
			return;
		}
		const after = captureSnapshot();
		if (snapshotsEqual(before, after)) return;
		const type = isAudio
			? handle === 'in'
				? 'UPDATE_AUDIO_FADE_IN'
				: 'UPDATE_AUDIO_FADE_OUT'
			: handle === 'in'
				? 'UPDATE_VIDEO_FADE_IN'
				: 'UPDATE_VIDEO_FADE_OUT';
		commandHistory.addUndoEntry({ type }, before);
		onedit();
	}

	function onFadePointerUp(event: PointerEvent): void {
		if (!fadeDrag || event.pointerId !== fadeDrag.pointerId) return;
		if (!fadeDrag.committed) {
			cleanupFadeDrag();
			return;
		}
		const next = computeFadeSeconds(event.clientX, fadeDrag.handle);
		commitFade(fadeDrag.handle, next);
		finishFadeDrag(false);
	}

	function onFadePointerCancel(event: PointerEvent): void {
		if (!fadeDrag || event.pointerId !== fadeDrag.pointerId) return;
		finishFadeDrag(true);
	}

	function onFadeLostCapture(event: PointerEvent): void {
		if (!fadeDrag || event.pointerId !== fadeDrag.pointerId) return;
		finishFadeDrag(true);
	}

	function onFadeKeyEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !fadeDrag) return;
		event.preventDefault();
		finishFadeDrag(true);
	}

	function startFadePointerDown(
		event: PointerEvent & { currentTarget: HTMLButtonElement },
		handle: FadeHandle
	): void {
		if (event.button !== 0 || !canInteract || fadeDrag || curveDrag) return;
		event.preventDefault();
		event.stopPropagation();
		const target = event.currentTarget;
		const before = captureSnapshot();
		const beforeItem = timelineStore.itemById.get(item.id);
		if (!beforeItem) return;
		fadeDrag = {
			handle,
			pointerId: event.pointerId,
			startClientX: event.clientX,
			committed: false,
			beforeSnapshot: before,
			beforeItem: { ...beforeItem },
			target
		};
		editing = handle;
		hoveredFade = handle;
		try {
			target.setPointerCapture(event.pointerId);
		} catch {
			// ignore
		}
		target.addEventListener('lostpointercapture', onFadeLostCapture);
		window.addEventListener('pointermove', onFadePointerMove);
		window.addEventListener('pointerup', onFadePointerUp);
		window.addEventListener('pointercancel', onFadePointerCancel);
		window.addEventListener('keydown', onFadeKeyEscape);
	}

	function commitCurve(handle: FadeHandle, curve: number, curveX: number): void {
		const clampedCurve = clampAudioFadeCurve(curve);
		const clampedX = clampAudioFadeCurveX(curveX);
		const patch: Partial<TimelineItem> = {};
		if (handle === 'in') {
			patch.audioFadeInCurve = clampedCurve;
			patch.audioFadeInCurveX = clampedX;
		} else {
			patch.audioFadeOutCurve = clampedCurve;
			patch.audioFadeOutCurveX = clampedX;
		}
		timelineStore._updateItems([{ id: item.id, patch }]);
	}

	function computeCurve(clientX: number, clientY: number, handle: FadeHandle): CurveBias {
		if (!container) return { curve: 0, curveX: AUDIO_FADE_CURVE_X_DEFAULT };
		const rect = container.getBoundingClientRect();
		const ratio = handle === 'in' ? fadeInRatio : fadeOutRatio;
		const fadePixels = ratio * rect.width;
		if (fadePixels <= 0 || rect.height <= 0)
			return { curve: 0, curveX: AUDIO_FADE_CURVE_X_DEFAULT };
		return getAudioFadeCurveFromOffset({
			handle,
			pointerOffsetX: clientX - rect.left,
			pointerOffsetY: clientY - rect.top,
			fadePixels,
			clipWidthPixels: rect.width,
			rowHeight: rect.height,
			progressStart:
				handle === 'in'
					? audioFadeIn > 0
						? (liveItem.audioFadeOffsets?.in ?? 0) / audioFadeIn
						: 0
					: audioFadeOut > 0
						? Math.max(
								0,
								1 - ((liveItem.audioFadeOffsets?.out ?? 0) + duration / fps) / audioFadeOut
							)
						: 0,
			progressEnd:
				handle === 'in'
					? audioFadeIn > 0
						? Math.min(1, ((liveItem.audioFadeOffsets?.in ?? 0) + duration / fps) / audioFadeIn)
						: 1
					: audioFadeOut > 0
						? 1 - (liveItem.audioFadeOffsets?.out ?? 0) / audioFadeOut
						: 1
		});
	}

	function cleanupCurveDrag(): void {
		if (!curveDrag) return;
		const completed = curveDrag;
		curveDrag = null;
		curveEditing = null;
		window.removeEventListener('pointermove', onCurvePointerMove);
		window.removeEventListener('pointerup', onCurvePointerUp);
		window.removeEventListener('pointercancel', onCurvePointerCancel);
		window.removeEventListener('keydown', onCurveKeyEscape);
		completed.target.removeEventListener('lostpointercapture', onCurveLostCapture);
		try {
			if (completed.target.hasPointerCapture(completed.pointerId))
				completed.target.releasePointerCapture(completed.pointerId);
		} catch {
			// ignore
		}
	}

	function restoreCurve(handle: FadeHandle, beforeItem: TimelineItem): void {
		const patch: Partial<TimelineItem> = { audioFadeOffsets: beforeItem.audioFadeOffsets };
		if (handle === 'in') {
			patch.audioFadeInCurve = beforeItem.audioFadeInCurve;
			patch.audioFadeInCurveX = beforeItem.audioFadeInCurveX;
		} else {
			patch.audioFadeOutCurve = beforeItem.audioFadeOutCurve;
			patch.audioFadeOutCurveX = beforeItem.audioFadeOutCurveX;
		}
		timelineStore._updateItems([{ id: item.id, patch }]);
	}

	function onCurvePointerMove(event: PointerEvent): void {
		if (!curveDrag || event.pointerId !== curveDrag.pointerId) return;
		const next = computeCurve(event.clientX, event.clientY, curveDrag.handle);
		commitCurve(curveDrag.handle, next.curve, next.curveX);
	}

	function finishCurveDrag(cancelled: boolean): void {
		if (!curveDrag) return;
		const before = curveDrag.beforeSnapshot;
		const beforeItem = curveDrag.beforeItem;
		const handle = curveDrag.handle;
		cleanupCurveDrag();
		if (cancelled) {
			restoreCurve(handle, beforeItem);
			return;
		}
		const after = captureSnapshot();
		if (snapshotsEqual(before, after)) return;
		commandHistory.addUndoEntry({ type: 'UPDATE_AUDIO_FADE_CURVE' }, before);
		onedit();
	}

	function onCurvePointerUp(event: PointerEvent): void {
		if (!curveDrag || event.pointerId !== curveDrag.pointerId) return;
		const next = computeCurve(event.clientX, event.clientY, curveDrag.handle);
		commitCurve(curveDrag.handle, next.curve, next.curveX);
		finishCurveDrag(false);
	}

	function onCurvePointerCancel(event: PointerEvent): void {
		if (!curveDrag || event.pointerId !== curveDrag.pointerId) return;
		finishCurveDrag(true);
	}

	function onCurveLostCapture(event: PointerEvent): void {
		if (!curveDrag || event.pointerId !== curveDrag.pointerId) return;
		finishCurveDrag(true);
	}

	function onCurveKeyEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !curveDrag) return;
		event.preventDefault();
		finishCurveDrag(true);
	}

	function startCurvePointerDown(
		event: PointerEvent & { currentTarget: HTMLButtonElement },
		handle: FadeHandle
	): void {
		if (event.button !== 0 || !canInteract || fadeDrag || curveDrag) return;
		const ratio = handle === 'in' ? fadeInRatio : fadeOutRatio;
		if (ratio <= 0) return;
		event.preventDefault();
		event.stopPropagation();
		const target = event.currentTarget;
		const before = captureSnapshot();
		const beforeItem = timelineStore.itemById.get(item.id);
		if (!beforeItem) return;
		curveDrag = {
			handle,
			pointerId: event.pointerId,
			beforeSnapshot: before,
			beforeItem: { ...beforeItem },
			target
		};
		curveEditing = handle;
		hoveredCurve = handle;
		try {
			target.setPointerCapture(event.pointerId);
		} catch {
			// ignore
		}
		target.addEventListener('lostpointercapture', onCurveLostCapture);
		window.addEventListener('pointermove', onCurvePointerMove);
		window.addEventListener('pointerup', onCurvePointerUp);
		window.addEventListener('pointercancel', onCurvePointerCancel);
		window.addEventListener('keydown', onCurveKeyEscape);
		const next = computeCurve(event.clientX, event.clientY, handle);
		commitCurve(handle, next.curve, next.curveX);
	}

	function adjustFadeWithKeyboard(event: KeyboardEvent, handle: FadeHandle): void {
		if (!canInteract) return;
		const current = handle === 'in' ? fadeIn : fadeOut;
		const max = duration > 0 && fps > 0 ? duration / fps : 5;
		const next = nextFadeKeyboardSeconds(current, event.key, event.shiftKey, fps, max, handle);
		if (next === null) return;
		event.preventDefault();
		const before = captureSnapshot();
		commitFade(handle, next);
		const after = captureSnapshot();
		if (!snapshotsEqual(before, after)) {
			commandHistory.addUndoEntry({ type: 'UPDATE_FADE_KEYBOARD' }, before);
			onedit();
		}
	}

	function adjustCurveWithKeyboard(event: KeyboardEvent, handle: FadeHandle): void {
		if (!canInteract) return;
		const rawCurve = handle === 'in' ? audioFadeInCurve : audioFadeOutCurve;
		const rawX = handle === 'in' ? audioFadeInCurveX : audioFadeOutCurveX;
		const next = nextCurveKeyboard(
			rawCurve,
			rawX,
			event.key,
			event.shiftKey,
			AUDIO_FADE_CURVE_X_DEFAULT
		);
		if (!next) return;
		event.preventDefault();
		const before = captureSnapshot();
		commitCurve(handle, next.curve, next.curveX);
		const after = captureSnapshot();
		if (!snapshotsEqual(before, after)) {
			commandHistory.addUndoEntry({ type: 'UPDATE_AUDIO_FADE_CURVE_KEYBOARD' }, before);
			onedit();
		}
	}

	function resetFade(handle: FadeHandle): void {
		if (!canInteract) return;
		const current = handle === 'in' ? fadeIn : fadeOut;
		if (current === 0) return;
		const before = captureSnapshot();
		commitFade(handle, 0);
		const after = captureSnapshot();
		if (!snapshotsEqual(before, after)) {
			commandHistory.addUndoEntry({ type: 'RESET_FADE' }, before);
			onedit();
		}
	}

	function resetCurve(handle: FadeHandle): void {
		if (!canInteract) return;
		const cur = handle === 'in' ? audioFadeInCurve : audioFadeOutCurve;
		const curX = handle === 'in' ? audioFadeInCurveX : audioFadeOutCurveX;
		if (cur === 0 && Math.abs(curX - AUDIO_FADE_CURVE_X_DEFAULT) < 0.001) return;
		const before = captureSnapshot();
		commitCurve(handle, 0, AUDIO_FADE_CURVE_X_DEFAULT);
		const after = captureSnapshot();
		if (!snapshotsEqual(before, after)) {
			commandHistory.addUndoEntry({ type: 'RESET_AUDIO_FADE_CURVE' }, before);
			onedit();
		}
	}

	function stopControlClick(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
	}

	$effect(() => {
		if (canInteract) return;
		if (fadeDrag) finishFadeDrag(true);
		if (curveDrag) finishCurveDrag(true);
	});

	onDestroy(() => {
		if (fadeDrag) {
			restoreFade(fadeDrag.handle, fadeDrag.beforeItem);
			cleanupFadeDrag();
		}
		if (curveDrag) {
			restoreCurve(curveDrag.handle, curveDrag.beforeItem);
			cleanupCurveDrag();
		}
	});

	const handleTop = '-2px';
	// Dead zone before a fade press becomes a fade drag (Kdenlive pattern): a press
	// that never travels stays a no-op instead of stamping a fade under the cursor.
	const FADE_DRAG_THRESHOLD_PIXELS = 4;
</script>

{#if isAudio || isVisual}
	<div
		bind:this={container}
		data-fade-handles={isAudio ? 'audio' : 'video'}
		data-clip-fade-controls={isAudio ? 'audio' : 'video'}
		class="pointer-events-none absolute inset-0"
	>
		{#if isAudio}
			<span class="sr-only" id={curveKeyboardHelpId}
				>{m.video_editor_audio_fade_curve_keyboard()}</span
			>
		{/if}
		<!-- Envelope paths: always visible, not density-controlled -->
		<svg
			class="pointer-events-none absolute inset-0 h-full w-full"
			viewBox="0 0 {FADE_VIEWBOX_WIDTH} {FADE_VIEWBOX_HEIGHT}"
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			{#if isAudio}
				{#if audioFadeInCurvePath}
					<path
						d={audioFadeInCurvePath}
						style:fill="var(--video-editor-fade-shade)"
						data-fade-path="audio-in"
					/>
				{/if}
				{#if audioFadeOutCurvePath}
					<path
						d={audioFadeOutCurvePath}
						style:fill="var(--video-editor-fade-shade)"
						data-fade-path="audio-out"
					/>
				{/if}
			{:else if isVisual}
				{#if videoFadeInPath}
					<path
						d={videoFadeInPath}
						style:fill="var(--video-editor-fade-shade)"
						data-fade-path="video-in"
					/>
				{/if}
				{#if videoFadeOutPath}
					<path
						d={videoFadeOutPath}
						style:fill="var(--video-editor-fade-shade)"
						data-fade-path="video-out"
					/>
				{/if}
			{/if}
		</svg>

		<!-- Handles container: density-controlled -->
		<div
			class="pointer-events-none absolute inset-0 z-[60] transition-opacity duration-150 {densityVisibilityClass}"
			data-fade-handles-container
			hidden={!canInteract && !isAnyEditing}
		>
			<!-- Fade-in handle -->
			<Tip
				label={isAudio
					? m.video_editor_adjust_audio_fade_in()
					: m.video_editor_adjust_video_fade_in()}
				hint={keyboardHelp}
			>
				{#snippet trigger(props)}
					<button
						{...mergeProps(props, {
							onpointerdown: (e: PointerEvent & { currentTarget: HTMLButtonElement }) =>
								startFadePointerDown(e, 'in'),
							onkeydown: (e: KeyboardEvent) => adjustFadeWithKeyboard(e, 'in'),
							onfocus: () => (hoveredFade = 'in'),
							onblur: () => {
								if (editing !== 'in' && curveEditing !== 'in')
									hoveredFade = hoveredFade === 'in' ? null : hoveredFade;
							}
						})}
						bind:this={fadeInHandle}
						type="button"
						role="slider"
						class="absolute flex h-4 w-4 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center rounded-[2px] transition-opacity focus-visible:ring-2 focus-visible:ring-[var(--video-editor-focus)] focus-visible:outline-none [@media(pointer:coarse)]:h-7 [@media(pointer:coarse)]:w-7 {fadeInPercent <=
						0
							? 'translate-x-0'
							: '-translate-x-1/2'} {densityPointerClass} opacity-100"
						style="left:{fadeInPercent}%; top:{handleTop}"
						disabled={!canInteract}
						aria-disabled={!canInteract}
						tabindex={canInteract ? 0 : -1}
						aria-label={isAudio
							? m.video_editor_adjust_audio_fade_in()
							: m.video_editor_adjust_video_fade_in()}
						aria-valuemin={0}
						aria-valuemax={duration > 0 && fps > 0 ? duration / fps : 10}
						aria-valuenow={fadeIn}
						aria-valuetext={isAudio
							? m.video_editor_fade_in_readout({ seconds: fadeIn.toFixed(2) })
							: m.video_editor_fade_in_readout({ seconds: fadeIn.toFixed(2) })}
						data-fade-handle="in"
						data-fade-kind={isAudio ? 'audio' : 'video'}
						onclickcapture={stopControlClick}
						ondblclick={(e) => {
							e.preventDefault();
							e.stopPropagation();
							resetFade('in');
						}}
						onmouseenter={() => (hoveredFade = 'in')}
						onmouseleave={() => {
							if (editing !== 'in' && curveEditing !== 'in')
								hoveredFade = hoveredFade === 'in' ? null : hoveredFade;
						}}
					>
						<span
							class="pointer-events-none h-2.5 w-2.5 rounded-[2px] border border-[var(--video-editor-keyframe-outline)] bg-[var(--video-editor-handle)] shadow-[0_0_0_1px_var(--video-editor-shadow)] after:absolute after:top-full after:left-1/2 after:-translate-x-1/2 after:border-s-[3px] after:border-e-[3px] after:border-t-[4px] after:border-s-transparent after:border-e-transparent after:border-t-[var(--video-editor-handle)]"
							aria-hidden="true"
						></span>
					</button>
				{/snippet}
			</Tip>
			<!-- Fade-out handle -->
			<Tip
				label={isAudio
					? m.video_editor_adjust_audio_fade_out()
					: m.video_editor_adjust_video_fade_out()}
				hint={keyboardHelp}
			>
				{#snippet trigger(props)}
					<button
						{...mergeProps(props, {
							onpointerdown: (e: PointerEvent & { currentTarget: HTMLButtonElement }) =>
								startFadePointerDown(e, 'out'),
							onkeydown: (e: KeyboardEvent) => adjustFadeWithKeyboard(e, 'out'),
							onfocus: () => (hoveredFade = 'out'),
							onblur: () => {
								if (editing !== 'out' && curveEditing !== 'out')
									hoveredFade = hoveredFade === 'out' ? null : hoveredFade;
							}
						})}
						bind:this={fadeOutHandle}
						type="button"
						role="slider"
						class="absolute flex h-4 w-4 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center rounded-[2px] transition-opacity focus-visible:ring-2 focus-visible:ring-[var(--video-editor-focus)] focus-visible:outline-none [@media(pointer:coarse)]:h-7 [@media(pointer:coarse)]:w-7 {fadeOutLeft >=
						100
							? '-translate-x-full'
							: '-translate-x-1/2'} {densityPointerClass} opacity-100"
						disabled={!canInteract}
						aria-disabled={!canInteract}
						tabindex={canInteract ? 0 : -1}
						style="left:{fadeOutLeft}%; top:{handleTop}"
						aria-label={isAudio
							? m.video_editor_adjust_audio_fade_out()
							: m.video_editor_adjust_video_fade_out()}
						aria-valuemin={0}
						aria-valuemax={duration > 0 && fps > 0 ? duration / fps : 10}
						aria-valuenow={fadeOut}
						aria-valuetext={isAudio
							? m.video_editor_fade_out_readout({ seconds: fadeOut.toFixed(2) })
							: m.video_editor_fade_out_readout({ seconds: fadeOut.toFixed(2) })}
						data-fade-handle="out"
						data-fade-kind={isAudio ? 'audio' : 'video'}
						onclickcapture={stopControlClick}
						ondblclick={(e) => {
							e.preventDefault();
							e.stopPropagation();
							resetFade('out');
						}}
						onmouseenter={() => (hoveredFade = 'out')}
						onmouseleave={() => {
							if (editing !== 'out' && curveEditing !== 'out')
								hoveredFade = hoveredFade === 'out' ? null : hoveredFade;
						}}
					>
						<span
							class="pointer-events-none h-2.5 w-2.5 rounded-[2px] border border-[var(--video-editor-keyframe-outline)] bg-[var(--video-editor-handle)] shadow-[0_0_0_1px_var(--video-editor-shadow)] after:absolute after:top-full after:left-1/2 after:-translate-x-1/2 after:border-s-[3px] after:border-e-[3px] after:border-t-[4px] after:border-s-transparent after:border-e-transparent after:border-t-[var(--video-editor-handle)]"
							aria-hidden="true"
						></span>
					</button>
				{/snippet}
			</Tip>

			<!-- Audio curve dots -->
			{#if isAudio && audioFadeInCurvePoint}
				<Tip
					label={m.video_editor_adjust_audio_fade_in_curve()}
					hint={m.video_editor_audio_fade_curve_value({
						curve: audioFadeInCurve.toFixed(2),
						bias: audioFadeInCurveX.toFixed(2)
					})}
				>
					{#snippet trigger(props)}
						<button
							{...mergeProps(props, {
								onpointerdown: (e: PointerEvent & { currentTarget: HTMLButtonElement }) =>
									startCurvePointerDown(e, 'in'),
								onkeydown: (e: KeyboardEvent) => adjustCurveWithKeyboard(e, 'in'),
								onfocus: () => (hoveredCurve = 'in'),
								onblur: () => {
									if (curveEditing !== 'in')
										hoveredCurve = hoveredCurve === 'in' ? null : hoveredCurve;
								}
							})}
							bind:this={curveInHandle}
							type="button"
							role="slider"
							class="absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-move touch-none items-center justify-center rounded-full transition-opacity focus-visible:ring-2 focus-visible:ring-[var(--video-editor-focus)] focus-visible:outline-none {densityPointerClass} {curveEditing ===
								'in' || hoveredCurve === 'in'
								? 'opacity-100'
								: 'opacity-0 group-hover/timeline-item:opacity-100'}"
							style="left:{(audioFadeInCurvePoint.x / FADE_VIEWBOX_WIDTH) *
								100}%; top:{audioFadeInCurvePoint.y}%"
							aria-label={m.video_editor_adjust_audio_fade_in_curve()}
							aria-describedby={curveKeyboardHelpId}
							disabled={!canInteract}
							aria-disabled={!canInteract}
							tabindex={canInteract ? 0 : -1}
							aria-valuemin={-1}
							aria-valuemax={1}
							aria-valuenow={audioFadeInCurve}
							aria-valuetext={m.video_editor_audio_fade_curve_value({
								curve: audioFadeInCurve.toFixed(2),
								bias: audioFadeInCurveX.toFixed(2)
							})}
							data-fade-curve-dot="in"
							data-fade-kind="audio"
							onclickcapture={stopControlClick}
							ondblclick={(e) => {
								e.preventDefault();
								e.stopPropagation();
								resetCurve('in');
							}}
							onmouseenter={() => (hoveredCurve = 'in')}
							onmouseleave={() => {
								if (curveEditing !== 'in')
									hoveredCurve = hoveredCurve === 'in' ? null : hoveredCurve;
							}}
						>
							<span
								class="pointer-events-none h-2.5 w-2.5 rounded-full border border-[var(--video-editor-keyframe-outline)] shadow-[0_0_0_1px_var(--video-editor-shadow)] {curveEditing ===
									'in' || hoveredCurve === 'in'
									? 'bg-[var(--video-editor-accent-strong)]'
									: 'bg-[var(--video-editor-accent)]'}"
								aria-hidden="true"
							></span>
						</button>
					{/snippet}
				</Tip>
			{/if}
			{#if isAudio && audioFadeOutCurvePoint}
				<Tip
					label={m.video_editor_adjust_audio_fade_out_curve()}
					hint={m.video_editor_audio_fade_curve_value({
						curve: audioFadeOutCurve.toFixed(2),
						bias: audioFadeOutCurveX.toFixed(2)
					})}
				>
					{#snippet trigger(props)}
						<button
							{...mergeProps(props, {
								onpointerdown: (e: PointerEvent & { currentTarget: HTMLButtonElement }) =>
									startCurvePointerDown(e, 'out'),
								onkeydown: (e: KeyboardEvent) => adjustCurveWithKeyboard(e, 'out'),
								onfocus: () => (hoveredCurve = 'out'),
								onblur: () => {
									if (curveEditing !== 'out')
										hoveredCurve = hoveredCurve === 'out' ? null : hoveredCurve;
								}
							})}
							bind:this={curveOutHandle}
							type="button"
							role="slider"
							class="absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-move touch-none items-center justify-center rounded-full transition-opacity focus-visible:ring-2 focus-visible:ring-[var(--video-editor-focus)] focus-visible:outline-none {densityPointerClass} {curveEditing ===
								'out' || hoveredCurve === 'out'
								? 'opacity-100'
								: 'opacity-0 group-hover/timeline-item:opacity-100'}"
							style="left:{(audioFadeOutCurvePoint.x / FADE_VIEWBOX_WIDTH) *
								100}%; top:{audioFadeOutCurvePoint.y}%"
							aria-label={m.video_editor_adjust_audio_fade_out_curve()}
							aria-describedby={curveKeyboardHelpId}
							disabled={!canInteract}
							aria-disabled={!canInteract}
							tabindex={canInteract ? 0 : -1}
							aria-valuemin={-1}
							aria-valuemax={1}
							aria-valuenow={audioFadeOutCurve}
							aria-valuetext={m.video_editor_audio_fade_curve_value({
								curve: audioFadeOutCurve.toFixed(2),
								bias: audioFadeOutCurveX.toFixed(2)
							})}
							data-fade-curve-dot="out"
							data-fade-kind="audio"
							onclickcapture={stopControlClick}
							ondblclick={(e) => {
								e.preventDefault();
								e.stopPropagation();
								resetCurve('out');
							}}
							onmouseenter={() => (hoveredCurve = 'out')}
							onmouseleave={() => {
								if (curveEditing !== 'out')
									hoveredCurve = hoveredCurve === 'out' ? null : hoveredCurve;
							}}
						>
							<span
								class="pointer-events-none h-2.5 w-2.5 rounded-full border border-[var(--video-editor-keyframe-outline)] shadow-[0_0_0_1px_var(--video-editor-shadow)] {curveEditing ===
									'out' || hoveredCurve === 'out'
									? 'bg-[var(--video-editor-accent-strong)]'
									: 'bg-[var(--video-editor-accent)]'}"
								aria-hidden="true"
							></span>
						</button>
					{/snippet}
				</Tip>
			{/if}

			<TimelineFloatingReadout
				anchor={readoutHandle}
				text={readoutText}
				measureKey={readoutKey}
				kind={readoutCurve ?? readoutFade}
			/>
		</div>
	</div>
{/if}
