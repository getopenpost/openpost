<script lang="ts">
	/**
	 * Editor slider track: the shared Slider plus click-to-land on the track,
	 * so a click lands exactly under the pointer and a drag from there keeps
	 * previewing. Follows the gesture contract in `control-gesture.ts`:
	 * `onbegin`, live `onValueChange`, then one `onValueCommit` or
	 * `onValueCancel` per press or keyboard step.
	 */
	import { Slider } from '$lib/components/ui/slider';
	import { cn } from '$lib/utils';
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
		trackClass = '',
		rangeClass = '',
		class: className = '',
		ondblclick,
		onbegin,
		onValueChange,
		onValueCommit,
		onValueCancel
	}: {
		label: string;
		value: number;
		min: number;
		max: number;
		step: number;
		disabled?: boolean;
		/** Announced thumb value, e.g. "50 %". */
		valueText?: string;
		describedBy?: string;
		trackClass?: string;
		rangeClass?: string;
		class?: string;
		ondblclick?: () => void;
		onbegin?: () => void;
		onValueChange?: (value: number) => void;
		onValueCommit?: (value: number) => void;
		onValueCancel?: () => void;
	} = $props();

	// Visual thumb width in px (the transparent hit area is larger). Kept in
	// sync with the shared Slider thumb visuals (md:size-3.5 / after:size-3.5).
	const TRACK_THUMB_WIDTH_PX = 14;

	let trackDrag: { pointerId: number; lastValue: number } | null = null;

	function landFromClientX(container: HTMLElement, clientX: number): number | null {
		const track = container.querySelector('[data-slot="slider-track"]');
		if (!(track instanceof HTMLElement)) return null;
		const rect = track.getBoundingClientRect();
		const next = sliderValueFromPointer(
			{ clientX, trackLeft: rect.left, trackWidth: rect.width, thumbWidthPx: TRACK_THUMB_WIDTH_PX },
			{ min, max, step }
		);
		return Number.isFinite(next) ? next : null;
	}

	function handlePointerDown(event: PointerEvent): void {
		if (disabled || !event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const container = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		if (!container) return;
		// Thumb drags stay on the shared Slider's native gesture.
		if (event.target instanceof Element && event.target.closest('[data-slot="slider-thumb"]')) {
			onbegin?.();
			return;
		}
		const next = landFromClientX(container, event.clientX);
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		onbegin?.();
		onValueChange?.(next);
		try {
			container.setPointerCapture(event.pointerId);
		} catch {
			// Pointer capture is best-effort; the click still commits below.
		}
		trackDrag = { pointerId: event.pointerId, lastValue: next };
	}

	function handlePointerMove(event: PointerEvent): void {
		if (!trackDrag || event.pointerId !== trackDrag.pointerId) return;
		const container = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		const next = container ? landFromClientX(container, event.clientX) : null;
		if (next === null) return;
		trackDrag.lastValue = next;
		onValueChange?.(next);
	}

	function handlePointerUp(event: PointerEvent): void {
		if (!trackDrag || event.pointerId !== trackDrag.pointerId) return;
		const lastValue = trackDrag.lastValue;
		trackDrag = null;
		onValueCommit?.(lastValue);
	}

	function handlePointerCancel(event: PointerEvent): void {
		if (!trackDrag || event.pointerId !== trackDrag.pointerId) return;
		trackDrag = null;
		onValueCancel?.();
	}
</script>

<div
	role="group"
	aria-label={label}
	class={cn('flex min-w-0 touch-none items-center', className)}
	{ondblclick}
	onpointerdown={handlePointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerCancel}
	title={label}
>
	<Slider
		{value}
		{min}
		{max}
		{step}
		{disabled}
		ariaLabel={label}
		ariaValueText={valueText}
		ariaDescribedBy={describedBy}
		{onValueChange}
		{onValueCommit}
		{onValueCancel}
		onKeydown={(event) => event.stopPropagation()}
		{trackClass}
		{rangeClass}
		class="h-[var(--editor-22,22px)] md:h-[var(--editor-22,22px)] [@media(pointer:coarse)]:h-11"
	/>
</div>
