<script lang="ts">
	/**
	 * The one numeric control row of the editors.
	 *
	 * Label, optional slider, boxed scrub field with the unit inside, keyframe
	 * slot, and a reset arrow while the value differs from `defaultValue`.
	 * Drag the label or the field to scrub (Shift x10, Alt x0.1), use the
	 * arrows to step, type and press Enter to commit, Esc to cancel; double-
	 * click the field or the slider to reset. Values display in the interface
	 * locale with `precision` decimals (by default the decimals of
	 * `step * displayScale`).
	 *
	 * One undo entry per gesture: `oninput` previews live and must not write
	 * history; `oncommit` fires exactly once when the gesture ends. See
	 * `control-gesture.ts` for the full contract; Video Editor sections pass
	 * `createPropertyGesture(...)` callbacks.
	 *
	 * ```svelte
	 * <NumberControl label={m.common_rotation()} value={rotation} min={-180} max={180}
	 *   unit="°" defaultValue={0} {...rotationGesture}>
	 *   {#snippet keyframe()}<PropertyKeyframeButton ... />{/snippet}
	 * </NumberControl>
	 * ```
	 */
	import type { Snippet } from 'svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ControlRow from './control-row.svelte';
	import { ControlGesture } from './control-gesture';
	import ScrubField from './scrub-field.svelte';
	import { scrubGesture } from './scrub-gesture';
	import { decimalsForStep, formatNumber, parseNumber } from './scrub-math';
	import Slider from './slider.svelte';

	let {
		label,
		value,
		defaultValue,
		min,
		max,
		step = 1,
		unit = '',
		precision,
		displayScale = 1,
		format,
		parse,
		slider = min !== undefined && max !== undefined,
		fieldWidth,
		disabled = false,
		describedBy,
		resetLabel,
		tooltip,
		class: className = '',
		onbegin,
		oninput,
		oncommit,
		oncancel,
		keyframe
	}: {
		label: string;
		/** Model value; null shows "Mixed" (selection with different values). */
		value: number | null;
		/** Reset target; the reset arrow shows while the value differs from it. */
		defaultValue?: number;
		min?: number;
		max?: number;
		/** Scrub and arrow step, in model units. */
		step?: number;
		/** Unit shown inside the field ("px", "%", "dB"). Typing it is optional. */
		unit?: string;
		precision?: number;
		/** Display multiplier: 100 shows a 0-1 model value as 0-100. */
		displayScale?: number;
		/** Custom display text for a model value (replaces scale and precision). */
		format?: (value: number) => string;
		/** Custom parser from typed text to a model value. */
		parse?: (text: string) => number | null;
		/** Show the slider; defaults to true when both bounds are set. */
		slider?: boolean;
		/** Width of the field; by default it fits the longest value, so fields line up. */
		fieldWidth?: string;
		disabled?: boolean;
		describedBy?: string;
		resetLabel?: string;
		/** Label tooltip when the label alone is not enough (defaults to the label). */
		tooltip?: string;
		class?: string;
		/** Gesture start: snapshot state for undo. */
		onbegin?: () => void;
		/** Live preview while dragging or typing. Never writes history. */
		oninput?: (value: number) => void;
		/** Final value; fires once per gesture. Write one history entry here. */
		oncommit: (value: number) => void;
		/** Gesture abandoned (Esc, empty draft): restore the snapshot. */
		oncancel?: () => void;
		keyframe?: Snippet;
	} = $props();

	let live = $state<number | null>(null);
	const gesture = new ControlGesture(
		() => ({ onbegin, oninput, oncommit, oncancel }),
		() => ({ min, max }),
		(next) => (live = next)
	);

	const shown = $derived(live ?? value);
	const locale = $derived(getLocaleTag());
	const digits = $derived(precision ?? decimalsForStep(step * displayScale));
	const modified = $derived(
		defaultValue !== undefined &&
			value !== null &&
			Math.abs(value - defaultValue) > Math.max(1e-9, step / 1000)
	);

	function display(next: number): string {
		return format ? format(next) : formatNumber(next * displayScale, digits, locale);
	}

	/** Room for the longest value the field can show, so scrubbing never resizes it. */
	const autoWidth = $derived.by(() => {
		const longest = Math.max(
			...[min, max, shown].map((next) =>
				next === undefined || next === null ? 0 : display(next).length
			)
		);
		return `max(4rem, calc(${longest + unit.length}ch + 1.375rem))`;
	});

	function read(text: string): number | null {
		if (parse) return parse(text);
		const parsed = parseNumber(text, { unit });
		return parsed === null ? null : parsed / displayScale;
	}

	function reset(): void {
		if (disabled || defaultValue === undefined) return;
		gesture.commit(defaultValue);
	}

	const labelScrub = scrubGesture(() => ({
		disabled,
		value: shown,
		fallback: defaultValue ?? min,
		step,
		min,
		max,
		onscrub: (next) => gesture.input(next),
		onrelease: (moved) => {
			if (moved) gesture.release();
		},
		oncancel: () => gesture.cancel()
	}));
</script>

<ControlRow
	{label}
	{tooltip}
	{disabled}
	{modified}
	{resetLabel}
	labelAttachment={labelScrub}
	onreset={reset}
	{keyframe}
	class={className}
>
	{#if slider && min !== undefined && max !== undefined}
		<Slider
			{label}
			value={shown ?? defaultValue ?? min}
			{min}
			{max}
			{step}
			{disabled}
			{describedBy}
			valueText={shown === null ? undefined : `${display(shown)}${unit ? ` ${unit}` : ''}`}
			class="flex-1"
			ondblclick={reset}
			onbegin={() => gesture.begin()}
			oninput={(next) => gesture.input(next)}
			oncommit={(next) => gesture.commit(next)}
			oncancel={() => gesture.cancel()}
		/>
	{/if}
	<div
		class="ms-auto flex max-w-full shrink-0 text-[0.75rem]/4 tabular-nums [@media(pointer:coarse)]:text-base"
		style:width={fieldWidth ?? autoWidth}
	>
		<ScrubField
			boxed
			ariaLabel={label}
			ariaDescribedBy={describedBy}
			value={shown}
			{min}
			{max}
			{step}
			format={display}
			parse={read}
			suffix={unit}
			resetValue={defaultValue}
			placeholder={m.common_mixed()}
			{disabled}
			onbegin={() => gesture.begin()}
			onValueChange={(next) => gesture.input(next)}
			onValueCommit={(next) => gesture.commit(next)}
			onValueCancel={() => gesture.cancel()}
		/>
	</div>
</ControlRow>
