<script lang="ts">
	/**
	 * Editor panel section: sentence-case header with a chevron, collapsible,
	 * remembers its open state per `id` on this device, and does not mount its
	 * children while collapsed. When collapsed it shows an optional one-line
	 * `summary` ("Brightness +0.2, Vignette"). `actions` render at the header's
	 * end (an enable switch, an overflow menu) and never toggle the section.
	 */
	import { untrack, type Snippet } from 'svelte';
	import { ThemeIcon } from '$lib/themes/icons';
	import { cn } from '$lib/utils';
	import { rememberSectionOpen, sectionOpen } from './section-state';

	let {
		id,
		label,
		summary,
		defaultOpen = true,
		disabled = false,
		class: className = '',
		actions,
		children
	}: {
		/** Stable id for the remembered state, e.g. "inspector.transform". */
		id: string;
		label: string;
		/** Shown while collapsed. Keep it to one short line. */
		summary?: string;
		defaultOpen?: boolean;
		disabled?: boolean;
		class?: string;
		actions?: Snippet;
		children: Snippet;
	} = $props();

	// The remembered state seeds the section once; later toggles own it.
	let open = $state(untrack(() => sectionOpen(id, defaultOpen)));
	const contentId = $derived(`editor-section-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`);

	function toggle(): void {
		if (disabled) return;
		open = !open;
		rememberSectionOpen(id, open);
	}
</script>

<section
	class={cn('border-t border-[var(--video-editor-border)]', className)}
	data-editor-section={id}
	data-open={open}
>
	<div
		class="flex min-h-[var(--editor-25,25px)] items-center gap-1 pe-1.5 [@media(pointer:coarse)]:min-h-11"
	>
		<button
			type="button"
			class="flex min-h-[var(--editor-25,25px)] min-w-0 flex-1 items-center gap-1.5 ps-2.5 text-start focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
			aria-expanded={open}
			aria-controls={contentId}
			{disabled}
			onclick={toggle}
		>
			<ThemeIcon
				role="chevron-down"
				class={cn(
					'size-3 shrink-0 text-[var(--video-editor-muted)] transition-transform motion-reduce:transition-none',
					!open && '-rotate-90 rtl:rotate-90'
				)}
			/>
			<span class="shrink-0 truncate text-xs font-medium text-[var(--video-editor-text)]"
				>{label}</span
			>
			{#if !open && summary}
				<span
					class="min-w-0 flex-1 truncate text-end text-xs text-[var(--video-editor-muted)]"
					title={summary}>{summary}</span
				>
			{/if}
		</button>
		{#if actions}
			<span class="flex shrink-0 items-center gap-1" data-editor-section-actions
				>{@render actions()}</span
			>
		{/if}
	</div>
	{#if open}
		<div id={contentId} class="flex flex-col pb-2">
			{@render children()}
		</div>
	{/if}
</section>
