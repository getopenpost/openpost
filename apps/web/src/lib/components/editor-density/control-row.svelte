<script lang="ts">
	/**
	 * The 28px editor control row around 24px controls: sentence-case label (truncates, full text
	 * in the tooltip), a reset arrow beside it while the value differs from its default, the
	 * control, and the keyframe diamond for animatable values. Controls end on one edge down a
	 * panel: a panel with any keyframe diamond keeps its place in every row (editor-density.css),
	 * and one without gives the room to the controls.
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
		/** Makes the label a scrub handle (NumberControl passes its scrub gesture). */
		labelAttachment?: Attachment<HTMLElement>;
		/**
		 * Smallest width the control needs (paired X/Y or W/H fields). When the
		 * row is narrower, the control moves under the label.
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
	<div class="flex w-[32%] max-w-28 min-w-12 shrink-0 items-center">
		<Tip label={labelTip?.label ?? ''} hint={labelTip?.hint} disabled={!labelTip} side="top">
			{#snippet trigger(props)}
				<span
					{...props}
					id={labelId}
					class={cn(
						'min-w-0 truncate text-[var(--video-editor-muted)]',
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
		{#if modified && onreset}
			<button
				type="button"
				{disabled}
				class="-me-1.5 grid size-5 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
				aria-label={resetLabel ?? m.editor_control_reset({ name: label })}
				data-editor-control-reset
				onclick={onreset}
			>
				<ThemeIcon role="undo" class="size-3" />
			</button>
		{/if}
	</div>
	<div
		class={cn('flex min-w-0 flex-1 items-center gap-1', !keyframe && 'pe-(--editor-row-end,0px)')}
		style:min-width={fieldsMinWidth && `calc(${fieldsMinWidth} + var(--editor-row-end, 0px))`}
	>
		{@render children()}
		{#if keyframe}
			<span
				class="flex h-6 min-w-6 shrink-0 items-center justify-center [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
				data-editor-keyframe>{@render keyframe()}</span
			>
		{/if}
	</div>
</div>
