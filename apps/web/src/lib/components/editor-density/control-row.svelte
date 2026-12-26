<script lang="ts">
	/**
	 * The 28px editor control row around 24px controls: sentence-case label (truncates, full text
	 * in the tooltip), the control, then two fixed affordance slots so values
	 * line up down a panel (rows without slots keep the same end edge): the keyframe diamond (only for animatable values)
	 * and the reset arrow (only while the value differs from its default).
	 *
	 * Rows are layout only. Use NumberControl, SwitchRow, SelectRow,
	 * SegmentedRow or ColorRow for a value; use ControlRow directly to place a
	 * custom control or two NumberFields (Position X and Y) in one row.
	 */
	import type { Snippet } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';
	import { Tip } from '@openpost/ui/components/tooltip';

	let {
		label,
		labelId,
		tooltip,
		disabled = false,
		modified = false,
		overridden = false,
		resetLabel,
		affordances = true,
		labelAttachment,
		fieldsMinWidth,
		class: className = '',
		onreset,
		keyframe,
		children
	}: {
		label: string;
		/** Id for the label element, for `aria-labelledby` on custom controls. */
		labelId?: string;
		/** Tooltip on the label; defaults to the label (useful when it truncates). */
		tooltip?: string;
		disabled?: boolean;
		/** Shows the reset arrow; pass true when the value differs from its default. */
		modified?: boolean;
		/**
		 * Marks a per-instance override (a template field changed on one nested
		 * sequence instance) with an accent dot before the label.
		 */
		overridden?: boolean;
		resetLabel?: string;
		/**
		 * Show the keyframe and reset slots. Without them the control still ends
		 * on the shared column edge, unless `fieldsMinWidth` lets it wrap.
		 */
		affordances?: boolean;
		/** Makes the label a scrub handle (NumberControl passes its scrub gesture). */
		labelAttachment?: Attachment<HTMLElement>;
		/**
		 * Smallest width the control needs (paired X/Y or W/H fields). When the
		 * row is narrower, the control and its affordances move under the label.
		 */
		fieldsMinWidth?: string;
		class?: string;
		onreset?: () => void;
		/** Keyframe diamond for animatable values (e.g. PropertyKeyframeButton). */
		keyframe?: Snippet;
		children: Snippet;
	} = $props();

	/** The label shows its full text in a tooltip only when it is cut off. */
	let labelTruncated = $state(false);
	const measureLabel: Attachment<HTMLElement> = (node) => {
		const update = () => (labelTruncated = node.scrollWidth > node.clientWidth + 1);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(node);
		return () => observer.disconnect();
	};
	const labelTip = $derived(
		tooltip && tooltip !== label ? { label, hint: tooltip } : labelTruncated ? { label } : null
	);
</script>

<div
	class={cn(
		'flex min-h-7 min-w-0 items-center gap-1.5 text-xs [@media(pointer:coarse)]:min-h-11',
		fieldsMinWidth && 'flex-wrap gap-y-0.5 py-0.5',
		className
	)}
	data-editor-control-row
>
	<Tip label={labelTip?.label ?? ''} hint={labelTip?.hint} disabled={!labelTip} side="top">
		{#snippet trigger(props)}
			<span
				{...props}
				id={labelId}
				class={cn(
					'w-[30%] max-w-28 min-w-12 shrink-0 truncate text-[var(--video-editor-muted)]',
					labelAttachment && !disabled && 'cursor-ew-resize touch-none select-none'
				)}
				{@attach measureLabel}
				{@attach labelAttachment}
				>{#if overridden}<span
						class="me-1 inline-block size-1.5 rounded-full bg-[var(--video-editor-accent)] align-middle"
						aria-hidden="true"
					></span><span class="sr-only">{m.editor_control_overridden()}</span>{/if}{label}</span
			>
		{/snippet}
	</Tip>
	<!-- The control and its affordances wrap under the label together. -->
	<div
		class={cn(
			'flex min-w-0 flex-1 items-center gap-1',
			!affordances && !fieldsMinWidth && 'pe-13 [@media(pointer:coarse)]:pe-0'
		)}
		style:min-width={fieldsMinWidth && affordances
			? `calc(${fieldsMinWidth} + 3.25rem)`
			: fieldsMinWidth}
	>
		<div class="flex min-w-0 flex-1 items-center gap-1">
			{@render children()}
		</div>
		{#if affordances}
			<span
				class="flex h-6 min-w-6 shrink-0 items-center justify-center [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
			>
				{#if keyframe}{@render keyframe()}{/if}
			</span>
			<span class="-ms-1 grid size-6 shrink-0 place-items-center [@media(pointer:coarse)]:size-11">
				{#if modified && onreset}
					<button
						type="button"
						{disabled}
						class="grid size-6 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
						aria-label={resetLabel ?? m.editor_control_reset({ name: label })}
						data-editor-control-reset
						onclick={onreset}
					>
						<ThemeIcon role="undo" class="size-3.5" />
					</button>
				{/if}
			</span>
		{/if}
	</div>
</div>
