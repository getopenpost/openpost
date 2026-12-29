<script lang="ts">
	/**
	 * The editor slider: one focusable `role="slider"` element whose track,
	 * range and thumb are drawn in CSS, so a full inspector mounts dozens of
	 * them cheaply. The shared `Slider` (bits-ui) stays for the rest of the app.
	 *
	 * Pressing the track lands the thumb under the pointer, pressing the thumb
	 * keeps the grab offset, and the drag continues under pointer capture.
	 * Arrows step (Shift x10), Page Up/Down step x10, Home/End jump to the
	 * ends; Left and Right follow the reading direction. Esc cancels.
	 *
	 * Gesture contract (`control-gesture.ts`): `onbegin` once, live `oninput`,
	 * then exactly one `oncommit` (pointer release, key release, blur) or
	 * `oncancel` (Esc, pointer cancel) per press or held key.
	 */
	import { onDestroy, untrack } from 'svelte';
	import { cn } from '#lib/utils.ts';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { sliderValueFromPointer } from './slider-track-math';

	let {
		label,
		value,
		min,
		max,
		step,
		disabled = false,
		valueText,
		describedBy,
		tip = false,
		class: className = '',
		ondblclick,
		onbegin,
		oninput,
		oncommit,
		oncancel
	}: {
		label: string;
		value: number;
		min: number;
		max: number;
		step: number;
		disabled?: boolean;
		/** Announced value, e.g. "50 %". */
		valueText?: string;
		describedBy?: string;
		/** A slider with no visible label names itself in a hover tooltip. */
		tip?: boolean;
		class?: string;
		ondblclick?: () => void;
		onbegin?: () => void;
		oninput?: (value: number) => void;
		oncommit?: (value: number) => void;
		oncancel?: () => void;
	} = $props();

	/** Visual thumb width in px; keep in sync with `--thumb` in the styles below. */
	const THUMB_PX = 14;

	let node = $state<HTMLDivElement>();
	const ratio = $derived(max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0);

	type Gesture =
		| {
				kind: 'pointer';
				pointerId: number;
				/** Geometry read once per press, so moves never force style or layout. */
				rect: DOMRect;
				rtl: boolean;
				grabOffset: number;
				last: number;
		  }
		| { kind: 'keyboard'; key: string; last: number };
	let gesture: Gesture | null = null;

	function quantize(next: number): number {
		const stepped = step > 0 ? min + Math.round((next - min) / step) * step : next;
		// Round off float noise from the step grid (0.1 + 0.2).
		const clean = Number(stepped.toFixed(10));
		return Math.min(max, Math.max(min, clean));
	}

	function isRtl(element: HTMLElement): boolean {
		return getComputedStyle(element).direction === 'rtl';
	}

	/** Pointer x in the slider's reading direction (mirrored in RTL). */
	function readingX(rect: DOMRect, rtl: boolean, clientX: number): number {
		return rtl ? rect.left + rect.right - clientX : clientX;
	}

	function valueAt(rect: DOMRect, rtl: boolean, clientX: number, grabOffset: number): number {
		return sliderValueFromPointer(
			{
				clientX: readingX(rect, rtl, clientX) - grabOffset,
				trackLeft: rect.left,
				trackWidth: rect.width,
				thumbWidthPx: THUMB_PX
			},
			{ min, max, step }
		);
	}

	function input(next: number): void {
		if (!gesture || !Number.isFinite(next)) return;
		if (next === gesture.last) return;
		gesture.last = next;
		oninput?.(next);
	}

	function commit(): void {
		if (!gesture) return;
		const last = gesture.last;
		gesture = null;
		oncommit?.(last);
	}

	function cancel(): void {
		if (!gesture) return;
		const active = gesture;
		gesture = null;
		if (active.kind === 'pointer' && node?.hasPointerCapture(active.pointerId))
			node.releasePointerCapture(active.pointerId);
		oncancel?.();
	}

	$effect(() => {
		if (disabled) untrack(cancel);
	});
	onDestroy(cancel);

	function handlePointerDown(event: PointerEvent): void {
		if (disabled || !event.isPrimary || gesture) return;
		if (!node || (event.pointerType === 'mouse' && event.button !== 0)) return;
		event.preventDefault();
		event.stopPropagation();
		node.focus({ preventScroll: true });
		const rect = node.getBoundingClientRect();
		const rtl = isRtl(node);
		const x = readingX(rect, rtl, event.clientX);
		const thumbCenter = rect.left + THUMB_PX / 2 + ratio * (rect.width - THUMB_PX);
		const grabOffset = Math.abs(x - thumbCenter) <= THUMB_PX / 2 ? x - thumbCenter : 0;
		try {
			node.setPointerCapture(event.pointerId);
		} catch {
			// Capture is best-effort; the press still lands and commits.
		}
		onbegin?.();
		gesture = { kind: 'pointer', pointerId: event.pointerId, rect, rtl, grabOffset, last: value };
		input(valueAt(rect, rtl, event.clientX, grabOffset));
	}

	function handlePointerMove(event: PointerEvent): void {
		if (gesture?.kind !== 'pointer' || event.pointerId !== gesture.pointerId) return;
		input(valueAt(gesture.rect, gesture.rtl, event.clientX, gesture.grabOffset));
	}

	function handlePointerUp(event: PointerEvent): void {
		if (gesture?.kind !== 'pointer' || event.pointerId !== gesture.pointerId) return;
		commit();
	}

	function handlePointerCancel(event: PointerEvent): void {
		if (gesture?.kind !== 'pointer' || event.pointerId !== gesture.pointerId) return;
		cancel();
	}

	function keyTarget(event: KeyboardEvent, from: number): number | null {
		const big = step * 10;
		const unit = event.shiftKey ? big : step;
		const rtl = node ? isRtl(node) : false;
		switch (event.key) {
			case 'ArrowUp':
				return from + unit;
			case 'ArrowDown':
				return from - unit;
			case 'ArrowRight':
				return rtl ? from - unit : from + unit;
			case 'ArrowLeft':
				return rtl ? from + unit : from - unit;
			case 'PageUp':
				return from + big;
			case 'PageDown':
				return from - big;
			case 'Home':
				return min;
			case 'End':
				return max;
			default:
				return null;
		}
	}

	function shouldStep(event: KeyboardEvent) {
		return gesture?.kind !== 'pointer' && !event.metaKey && !event.ctrlKey && !event.altKey;
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (disabled) return;
		if (event.key === 'Escape') {
			if (gesture) {
				// The Esc that cancels a gesture must not also close a panel.
				event.preventDefault();
				event.stopPropagation();
				cancel();
			}
			return;
		}
		if (!shouldStep(event)) return;
		const next = keyTarget(event, gesture?.last ?? value);
		if (next === null) return;
		// Slider keys never reach timeline shortcuts (arrows step frames there);
		// everything else (Undo, Space) still does.
		event.preventDefault();
		event.stopPropagation();
		if (!gesture) {
			onbegin?.();
			gesture = { kind: 'keyboard', key: event.key, last: value };
		} else if (gesture.kind === 'keyboard') {
			gesture.key = event.key;
		}
		input(quantize(next));
	}

	function handleKeyup(event: KeyboardEvent): void {
		if (gesture?.kind === 'keyboard' && event.key === gesture.key) commit();
	}

	function handleBlur(): void {
		if (gesture?.kind === 'keyboard') commit();
	}
</script>

{#snippet track()}
	<div
		bind:this={node}
		role="slider"
		tabindex={disabled ? -1 : 0}
		aria-label={label}
		aria-valuemin={min}
		aria-valuemax={max}
		aria-valuenow={value}
		aria-valuetext={valueText}
		aria-describedby={describedBy}
		aria-disabled={disabled || undefined}
		class={cn('editor-slider', tip ? 'w-full' : className)}
		style:--editor-slider-ratio={ratio}
		data-editor-slider
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerCancel}
		onlostpointercapture={handlePointerCancel}
		onkeydown={handleKeydown}
		onkeyup={handleKeyup}
		onblur={handleBlur}
		{ondblclick}
	></div>
{/snippet}

{#if tip}
	<Tip {label}>
		{#snippet trigger(props)}
			<span {...props} class={cn('inline-flex', className)}>{@render track()}</span>
		{/snippet}
	</Tip>
{:else}
	{@render track()}
{/if}

<style>
	.editor-slider {
		--thumb: 14px;
		--track: 4px;
		/* Thumb center along the track, in the reading direction. */
		--center: calc(var(--thumb) / 2 + var(--editor-slider-ratio) * (100% - var(--thumb)));
		position: relative;
		min-inline-size: calc(var(--thumb) * 2);
		block-size: 1.5rem;
		cursor: pointer;
		touch-action: none;
		user-select: none;
		outline: none;
	}

	.editor-slider::before {
		content: '';
		position: absolute;
		inset-inline: 0;
		inset-block-start: calc(50% - var(--track) / 2);
		block-size: var(--track);
		border-radius: 9999px;
		background: linear-gradient(
			to right,
			var(--video-editor-accent) var(--center),
			var(--video-editor-border) var(--center)
		);
	}

	.editor-slider:dir(rtl)::before {
		background: linear-gradient(
			to left,
			var(--video-editor-accent) var(--center),
			var(--video-editor-border) var(--center)
		);
	}

	.editor-slider::after {
		content: '';
		position: absolute;
		inset-block-start: calc(50% - var(--thumb) / 2);
		inset-inline-start: calc(var(--editor-slider-ratio) * (100% - var(--thumb)));
		box-sizing: border-box;
		inline-size: var(--thumb);
		block-size: var(--thumb);
		border: 2px solid var(--video-editor-accent);
		border-radius: 9999px;
		background: var(--video-editor-canvas);
		box-shadow: 0 1px 2px color-mix(in oklch, var(--video-editor-text) 18%, transparent);
		transition: box-shadow 120ms;
	}

	.editor-slider:hover::after,
	.editor-slider:focus-visible::after {
		box-shadow: 0 0 0 4px color-mix(in oklch, var(--video-editor-focus) 40%, transparent);
	}

	.editor-slider[aria-disabled='true'] {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.editor-slider[aria-disabled='true']::after {
		box-shadow: none;
	}

	@media (pointer: coarse) {
		.editor-slider {
			block-size: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.editor-slider::after {
			transition: none;
		}
	}
</style>
