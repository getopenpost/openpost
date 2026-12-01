<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { cn } from '#lib/utils.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import ScrubField from './scrub-field.svelte';
	import Slider from './slider.svelte';
	import { formatNumber } from './scrub-math';

	let {
		label,
		showLabel = true,
		value,
		min = 0,
		max = 100,
		step = 1,
		precision = 2,
		displayScale = 1,
		suffix = '',
		resetValue,
		resetLabel,
		valueWidth,
		placeholder = '',
		disabled = false,
		class: className = '',
		onbegin,
		onValueChange,
		onValueCommit,
		onValueCancel
	}: {
		label: string;
		showLabel?: boolean;
		/** Numeric model value; null renders `placeholder` (mixed selection). */
		value: number | null;
		min?: number;
		max?: number;
		step?: number;
		precision?: number;
		/**
		 * Multiplies the value for display only (e.g. 100 shows 0-1 values as
		 * 0-100 in the field and thumb announcements). Scrub-field edits are
		 * divided back before `onValueChange`/`onValueCommit` fire, which stay
		 * in model units, like the slider track.
		 */
		displayScale?: number;
		/** Unit shown after the field value; display-only, never parsed. */
		suffix?: string;
		resetValue?: number;
		/** Shows a reset button committing `resetValue` when provided. */
		resetLabel?: string;
		valueWidth?: string;
		/** Field placeholder, shown while `value` is null (mixed selection). */
		placeholder?: string;
		disabled?: boolean;
		class?: string;
		onbegin?: () => void;
		onValueChange?: (value: number) => void;
		onValueCommit?: (value: number) => void;
		onValueCancel?: () => void;
	} = $props();

	// The slider track always works in model units; a mixed (null) value parks
	// the thumb at the reset value so the track still points somewhere stable.
	const sliderValue = $derived(value ?? resetValue ?? min);
	const thumbValueText = $derived(
		displayScale !== 1 || suffix !== ''
			? `${formatNumber(sliderValue * displayScale, precision, getLocaleTag())}${suffix !== '' ? ` ${suffix}` : ''}`
			: undefined
	);

	function scrubChange(next: number): void {
		onValueChange?.(next / displayScale);
	}

	function scrubCommit(next: number): void {
		onValueCommit?.(next / displayScale);
	}

	function reset(): void {
		if (disabled || resetValue === undefined) return;
		onbegin?.();
		onValueCommit?.(resetValue);
	}
</script>

<div
	class={cn(
		'flex h-[var(--editor-22,22px)] items-center gap-1.5 [@media(pointer:coarse)]:h-auto [@media(pointer:coarse)]:min-h-11',
		className
	)}
	data-editor-slider-row
>
	{#if showLabel}<span class="min-w-0 flex-1 truncate text-[11px]">{label}</span>{/if}
	<Slider
		{label}
		value={sliderValue}
		{min}
		{max}
		{step}
		{disabled}
		valueText={thumbValueText}
		class="flex-2"
		ondblclick={reset}
		{onbegin}
		oninput={onValueChange}
		oncommit={onValueCommit}
		oncancel={onValueCancel}
	/>
	<ScrubField
		ariaLabel={label}
		value={value === null ? null : value * displayScale}
		min={min * displayScale}
		max={max * displayScale}
		step={step * displayScale}
		{precision}
		{suffix}
		{valueWidth}
		{placeholder}
		resetValue={resetValue === undefined ? undefined : resetValue * displayScale}
		{disabled}
		{onbegin}
		onValueChange={scrubChange}
		onValueCommit={scrubCommit}
		{onValueCancel}
	/>
	{#if resetLabel !== undefined && resetValue !== undefined}
		<Tip label={`${resetLabel}: ${label}`}>
			{#snippet trigger(props)}
				<Button
					{...props}
					type="button"
					variant="ghost"
					size="icon-xs"
					class="shrink-0 [@media(pointer:coarse)]:size-11"
					disabled={disabled || value === resetValue}
					aria-label={`${resetLabel}: ${label}`}
					onclick={reset}
				>
					<ThemeIcon role="undo" />
				</Button>
			{/snippet}
		</Tip>
	{/if}
</div>
