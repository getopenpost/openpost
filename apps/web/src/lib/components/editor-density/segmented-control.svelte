<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export interface SegmentedOption<T extends string = string> {
		value: T;
		label: string;
		/** Icon-only segments keep `label` as their accessible name and tooltip. */
		icon?: Snippet;
		disabled?: boolean;
		/** Why the option is disabled (tooltip and accessible description), or extra detail for the tooltip. */
		title?: string;
	}
</script>

<script lang="ts" generics="T extends string">
	/**
	 * Segmented control for an enum of up to four options, or for two or three
	 * views of the same data. Longer enums use SelectRow; peer views use
	 * EditorTabs. A radio group: arrows move and select, Home/End jump.
	 * The selected segment is raised, never filled with the accent colour.
	 */
	import type { Attachment } from 'svelte/attachments';
	import { cn } from '#lib/utils.ts';
	import { segments } from '@openpost/ui/motion';
	import { Tip } from '@openpost/ui/components/tooltip';

	let {
		label,
		value,
		options,
		disabled = false,
		fill = true,
		class: className = '',
		onchange
	}: {
		/** Accessible name of the group. */
		label: string;
		/** Selected value; null when a multi-selection has mixed values. */
		value: T | null;
		options: readonly SegmentedOption<T>[];
		disabled?: boolean;
		/** Stretch segments to the available width. */
		fill?: boolean;
		class?: string;
		onchange: (value: T) => void;
	} = $props();

	/** Text segments that are cut off show their full label in the tooltip. */
	let truncated = $state<Record<string, boolean>>({});
	const measure =
		(key: string): Attachment<HTMLElement> =>
		(node) => {
			const text = node.querySelector('span') ?? node;
			const update = () => (truncated[key] = text.scrollWidth > text.clientWidth + 1);
			update();
			const observer = new ResizeObserver(update);
			observer.observe(node);
			return () => observer.disconnect();
		};

	let group = $state<HTMLDivElement | null>(null);
	const reasonId = $props.id();
	const enabled = $derived(options.filter((option) => !option.disabled));
	const tabStop = $derived(
		enabled.find((option) => option.value === value) ?? enabled[0] ?? options[0]
	);

	function choose(option: SegmentedOption<T>): void {
		if (disabled || option.disabled || option.value === value) return;
		onchange(option.value);
	}

	function nextIndex(key: string, current: number, rtl: boolean) {
		if (key === 'Home') return 0;
		if (key === 'End') return enabled.length - 1;
		if (key === (rtl ? 'ArrowLeft' : 'ArrowRight') || key === 'ArrowDown')
			return (current + 1) % enabled.length;
		if (key === (rtl ? 'ArrowRight' : 'ArrowLeft') || key === 'ArrowUp')
			return (current - 1 + enabled.length) % enabled.length;
		return null;
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (disabled || !group || !enabled.length) return;
		const focused = event.target instanceof HTMLElement ? event.target.dataset.segmentValue : null;
		const current = enabled.findIndex((option) => option.value === (focused ?? tabStop?.value));
		const rtl = group.matches(':dir(rtl)');
		const next = nextIndex(event.key, current, rtl);
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		const option = enabled[next];
		if (!option) return;
		choose(option);
		group
			?.querySelector<HTMLButtonElement>(`[data-segment-value="${CSS.escape(option.value)}"]`)
			?.focus();
	}
</script>

<div
	bind:this={group}
	role="radiogroup"
	aria-label={label}
	aria-disabled={disabled || undefined}
	tabindex="-1"
	class={cn(
		'segments inline-flex h-6 min-w-0 items-stretch gap-px rounded-[var(--editor-radius,5px)] border border-field-border bg-[var(--video-editor-control)] p-px [--thumb-fill:var(--video-editor-panel)] [--thumb-shadow:0_0_0_1px_var(--video-editor-border)] [@media(pointer:coarse)]:h-11',
		fill && 'flex w-full',
		className
	)}
	onkeydown={handleKeydown}
	data-editor-segmented
	{@attach segments}
>
	{#each options as option, index (option.value)}
		{@const checked = option.value === value}
		{@const off = disabled || option.disabled === true}
		<!-- Disabled segments use aria-disabled: a disabled button gets no pointer events, so its reason tooltip could not open. -->
		<Tip
			label={option.label}
			hint={option.title && option.title !== option.label ? option.title : ''}
			disabled={!option.icon && !option.title && !truncated[option.value]}
		>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					role="radio"
					aria-checked={checked}
					aria-label={option.icon ? option.label : undefined}
					tabindex={option === tabStop ? 0 : -1}
					aria-disabled={off || undefined}
					aria-describedby={off && option.title ? `${reasonId}-${index}` : undefined}
					data-segment-value={option.value}
					class={cn(
						'inline-flex min-w-0 items-center justify-center gap-1 rounded-[calc(var(--editor-radius,5px)-1px)] px-1.5 text-xs whitespace-nowrap text-[var(--video-editor-muted)] transition-colors hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--video-editor-focus)] aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-disabled:hover:text-[var(--video-editor-muted)]',
						// Spare width goes around the labels, so a long one is not cut beside a short one.
						fill && 'flex-auto',
						checked && 'font-medium text-[var(--video-editor-text)]'
					)}
					onclick={() => choose(option)}
					{@attach measure(option.value)}
				>
					{#if option.icon}
						{@render option.icon()}
					{:else}
						<span class="truncate">{option.label}</span>
					{/if}
				</button>
			{/snippet}
		</Tip>
		{#if off && option.title}
			<span id={`${reasonId}-${index}`} class="sr-only">{option.title}</span>
		{/if}
	{/each}
</div>
