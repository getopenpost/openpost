<script module lang="ts">
	// Deterministic unique ids for suffix announcement wiring, one per instance.
	let nextSuffixId = 0;
</script>

<script lang="ts">
	/**
	 * Scrubbable numeric text field: the primitive under NumberField and
	 * NumberControl. Drag horizontally to scrub (Shift x10, Alt x0.1), click
	 * to type, arrows step, PageUp/PageDown x10, Enter or blur commits, Esc
	 * cancels, double-click resets. Values display in the interface locale.
	 *
	 * Callbacks follow the gesture contract in `control-gesture.ts`:
	 * `onbegin`, live `onValueChange`, then one `onValueCommit` or
	 * `onValueCancel`.
	 */
	import * as InputGroup from '@openpost/ui/components/input-group';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { cn } from '#lib/utils.ts';
	import { scrubGesture } from './scrub-gesture';
	import { clampValue, formatNumber, nudgeValue, parseNumber } from './scrub-math';

	let {
		ariaLabel,
		ariaDescribedBy,
		value,
		min,
		max,
		step = 1,
		precision = 2,
		format,
		parse,
		valueWidth = '4.25rem',
		resetValue,
		placeholder = '',
		suffix = '',
		prefix = '',
		boxed = false,
		disabled = false,
		class: className = '',
		onbegin,
		onValueChange,
		onValueCommit,
		onValueCancel
	}: {
		ariaLabel: string;
		ariaDescribedBy?: string;
		/** Numeric model value; null renders `placeholder` (mixed selection). */
		value: number | null;
		min?: number;
		max?: number;
		step?: number;
		/** Decimal places for the default locale formatting. */
		precision?: number;
		/** Custom display text for a value (replaces the locale formatting). */
		format?: (value: number) => string;
		/** Custom parser for typed text; null rejects the draft. */
		parse?: (text: string) => number | null;
		/** Width of a box that does not fill its container; the unit adds its own room. */
		valueWidth?: string;
		resetValue?: number;
		placeholder?: string;
		/**
		 * Unit rendered after the value (e.g. "frames" shows "12 frames").
		 *
		 * Display-only: the unit is a sibling of the input, never part of the
		 * typed text, so typing "5" parses and commits 5; a typed unit is
		 * ignored. It stays visible while editing, is announced through
		 * aria-describedby, and yields to the mixed placeholder while the
		 * value is null with nothing being typed.
		 */
		suffix?: string;
		/** Short leading label inside a boxed field (e.g. "X"); scrubs like the field. */
		prefix?: string;
		/**
		 * The box fills its container instead of taking `valueWidth`. Either way
		 * the prefix and the unit sit inside it and the whole box scrubs.
		 */
		boxed?: boolean;
		disabled?: boolean;
		/** Classes for the box. */
		class?: string;
		onbegin?: () => void;
		onValueChange?: (value: number) => void;
		onValueCommit?: (value: number) => void;
		onValueCancel?: () => void;
	} = $props();

	let input = $state<HTMLInputElement | null>(null);
	let draft = $state<string | null>(null);
	let gestureActive = false;

	const locale = $derived(getLocaleTag());
	const display = (next: number): string => format?.(next) ?? formatNumber(next, precision, locale);
	const read = (raw: string): number | null => parse?.(raw) ?? parseNumber(raw, { unit: suffix });
	const displayValue = $derived(draft ?? (value === null ? '' : display(value)));

	const suffixId = `scrub-field-suffix-${(nextSuffixId += 1)}`;
	// The unit stays visible while editing, but yields to the mixed placeholder.
	const suffixVisible = $derived(suffix !== '' && (draft !== null || value !== null));
	const describedBy = $derived.by(() => {
		const joined = [suffixVisible ? suffixId : null, ariaDescribedBy].filter(Boolean).join(' ');
		return joined === '' ? undefined : joined;
	});

	const boxWidth = $derived(
		suffix === '' ? valueWidth : `calc(${valueWidth} + ${suffix.length}ch)`
	);

	function beginGesture(): void {
		if (gestureActive) return;
		gestureActive = true;
		onbegin?.();
	}

	function setLive(next: number): void {
		beginGesture();
		const safe = clampValue(next, min, max);
		draft = display(safe);
		onValueChange?.(safe);
	}

	function commit(raw: string = displayValue): void {
		const parsed = read(raw);
		draft = null;
		gestureActive = false;
		if (parsed === null) {
			if (value !== null) onValueChange?.(value);
			onValueCancel?.();
			return;
		}
		onValueCommit?.(clampValue(parsed, min, max));
	}

	function revert(): void {
		draft = null;
		gestureActive = false;
		if (value !== null) onValueChange?.(value);
		onValueCancel?.();
	}

	const scrub = scrubGesture(() => ({
		disabled,
		value,
		fallback: resetValue,
		step,
		min,
		max,
		ignore: () => !input || document.activeElement === input,
		onscrub: setLive,
		onrelease: (moved) => {
			if (moved) commit();
			else {
				input?.focus();
				input?.select();
			}
		},
		oncancel: revert
	}));

	function handleDoubleClick(): void {
		if (!disabled && resetValue !== undefined) {
			beginGesture();
			gestureActive = false;
			draft = null;
			onValueCommit?.(clampValue(resetValue, min, max));
		}
	}

	function handleInput(event: Event): void {
		if (!(event.currentTarget instanceof HTMLInputElement)) return;
		const raw = event.currentTarget.value;
		draft = raw;
		const parsed = read(raw);
		if (parsed === null) return;
		beginGesture();
		onValueChange?.(clampValue(parsed, min, max));
	}

	function currentValue(): number {
		return read(draft ?? '') ?? value ?? resetValue ?? 0;
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (!(event.currentTarget instanceof HTMLInputElement)) return;
		event.stopPropagation();
		if (event.key === 'Enter') {
			if (draft !== null) commit(event.currentTarget.value);
			event.currentTarget.blur();
		} else if (event.key === 'Escape') {
			if (draft !== null) revert();
			event.currentTarget.blur();
		} else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault();
			const direction = event.key === 'ArrowUp' ? 1 : -1;
			setLive(
				nudgeValue(currentValue(), direction, step, { shift: event.shiftKey, alt: event.altKey })
			);
		} else if (event.key === 'PageUp' || event.key === 'PageDown') {
			event.preventDefault();
			const direction = event.key === 'PageUp' ? 1 : -1;
			setLive(nudgeValue(currentValue(), direction, step * 10));
		} else if (event.key === 'Home' && min !== undefined) {
			event.preventDefault();
			setLive(min);
		} else if (event.key === 'End' && max !== undefined) {
			event.preventDefault();
			setLive(max);
		}
	}

	function handleKeyup(event: KeyboardEvent): void {
		event.stopPropagation();
		if (
			(event.key === 'ArrowUp' ||
				event.key === 'ArrowDown' ||
				event.key === 'PageUp' ||
				event.key === 'PageDown' ||
				event.key === 'Home' ||
				event.key === 'End') &&
			draft !== null
		) {
			commit();
		}
	}
</script>

<InputGroup.Root
	size="xs"
	role={undefined}
	class={cn(
		'cursor-ew-resize touch-none gap-0.5 px-(--field-gutter) tabular-nums select-none',
		boxed ? 'flex-1' : 'w-auto shrink-0',
		disabled && 'opacity-50',
		className
	)}
	style={boxed ? undefined : `width: ${boxWidth};`}
	data-editor-number-field
	{@attach scrub}
	ondblclick={handleDoubleClick}
>
	{#if prefix}
		<span aria-hidden="true" class="shrink-0 text-[var(--video-editor-muted)]">{prefix}</span>
	{/if}
	<InputGroup.Input
		bind:ref={input}
		type="text"
		inputmode="decimal"
		autocomplete="off"
		{disabled}
		aria-label={ariaLabel}
		aria-describedby={describedBy}
		{placeholder}
		value={displayValue}
		class="cursor-ew-resize touch-none px-0 text-end select-none focus:cursor-text focus:select-auto [@media(pointer:coarse)]:min-w-0"
		oninput={handleInput}
		onkeydown={handleKeydown}
		onkeyup={handleKeyup}
		onblur={(event) => {
			if (draft !== null) commit(event.currentTarget.value);
		}}
	/>
	{#if suffixVisible}
		<span id={suffixId} class="shrink-0 whitespace-nowrap text-[var(--video-editor-muted)]"
			>{suffix}</span
		>
	{/if}
</InputGroup.Root>
