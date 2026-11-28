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
	import { Input } from '$lib/components/ui/input';
	import { getLocaleTag } from '$lib/i18n';
	import { cn } from '$lib/utils';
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
		 * Draws the field box around the input, the prefix and the unit, so the
		 * unit sits inside the field and the whole box scrubs. The box fills its
		 * container; `valueWidth` is ignored.
		 */
		boxed?: boolean;
		disabled?: boolean;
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

<!-- svelte-ignore a11y_no_static_element_interactions -- decorative gesture wrapper extending the input's drag target; the input owns the ARIA contract -->
<span
	class={boxed
		? 'flex h-[var(--editor-22,22px)] min-w-0 flex-1 cursor-ew-resize touch-none items-center gap-0.5 rounded-[var(--editor-radius,5px)] border border-[var(--video-editor-border)] bg-[var(--video-editor-field)] px-1 text-[var(--video-editor-field-text)] transition-colors select-none focus-within:border-[var(--video-editor-focus-border)] focus-within:ring-1 focus-within:ring-[var(--video-editor-focus)] hover:border-[var(--video-editor-focus-border)] [@media(pointer:coarse)]:h-11'
		: 'inline-flex shrink-0 cursor-ew-resize touch-none items-center select-none'}
	class:opacity-50={boxed && disabled}
	data-editor-number-field={boxed || undefined}
	{@attach scrub}
	ondblclick={handleDoubleClick}
>
	{#if prefix}
		<span
			aria-hidden="true"
			class="shrink-0 text-[10px] font-medium text-[var(--video-editor-muted)]">{prefix}</span
		>
	{/if}
	<Input
		bind:ref={input}
		type="text"
		inputmode="decimal"
		autocomplete="off"
		{disabled}
		aria-label={ariaLabel}
		aria-describedby={describedBy}
		{placeholder}
		value={displayValue}
		style={boxed ? undefined : `width: ${valueWidth};`}
		title={ariaLabel}
		class={cn(
			'h-[var(--editor-22,22px)] shrink-0 cursor-ew-resize touch-none px-1 text-end text-[11px] tabular-nums select-none focus:cursor-text focus:select-auto [@media(pointer:coarse)]:h-11',
			boxed &&
				'h-full min-h-0 w-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-inherit shadow-none hover:bg-transparent focus-visible:border-0 focus-visible:bg-transparent focus-visible:ring-0 disabled:bg-transparent [@media(pointer:coarse)]:h-full [@media(pointer:coarse)]:min-h-0 [@media(pointer:coarse)]:min-w-0',
			className
		)}
		oninput={handleInput}
		onkeydown={handleKeydown}
		onkeyup={handleKeyup}
		onblur={(event) => {
			if (draft !== null) commit(event.currentTarget.value);
		}}
	/>
	{#if suffixVisible}
		<span
			id={suffixId}
			class={boxed
				? 'shrink-0 text-[10px] whitespace-nowrap text-[var(--video-editor-muted)] tabular-nums select-none'
				: 'shrink-0 ps-0.5 text-[11px] whitespace-nowrap tabular-nums select-none'}
			class:opacity-60={!boxed && !disabled}
			class:opacity-35={!boxed && disabled}>{suffix}</span
		>
	{/if}
</span>
