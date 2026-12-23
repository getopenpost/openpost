<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Portal } from 'bits-ui';
	import { m } from '#lib/paraglide/messages.js';
	import { IsMobile } from '@openpost/ui/hooks/is-mobile.svelte';

	let {
		wide,
		open,
		label,
		conversationLabel,
		busy = false,
		list,
		conversation,
		aside,
		notice
	}: {
		/** Room for the list beside the conversation. */
		wide: boolean;
		open: boolean;
		label: string;
		conversationLabel: string;
		busy?: boolean;
		list: Snippet;
		conversation: Snippet;
		/** A third column, only where the window has room for it. */
		aside?: Snippet;
		/** Sits over the foot of the list, clear of the reply. */
		notice?: Snippet;
	} = $props();

	const phone = new IsMobile();
	const covered = $derived(!wide && open);

	// The conversation lies over the list, so the list keeps its place underneath.
	$effect(() => {
		if (!covered || !phone.current) return;
		const root = document.documentElement;
		const overflow = root.style.overflow;
		root.style.overflow = 'hidden';
		return () => (root.style.overflow = overflow);
	});

	/** iOS lays the keyboard over the page. Follow the part of the screen that is left. */
	function visibleScreen(element: HTMLElement) {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const fit = () => {
			element.style.height = `${viewport.height}px`;
			element.style.top = `${viewport.offsetTop}px`;
		};
		viewport.addEventListener('resize', fit);
		viewport.addEventListener('scroll', fit);
		fit();
		return () => {
			viewport.removeEventListener('resize', fit);
			viewport.removeEventListener('scroll', fit);
		};
	}
</script>

<div
	class={[
		'relative min-h-0 flex-1 md:min-h-80',
		wide &&
			(aside
				? 'grid grid-cols-[minmax(17rem,21rem)_minmax(0,1fr)_minmax(17rem,21rem)]'
				: 'grid grid-cols-[minmax(18rem,23rem)_minmax(0,1fr)]')
	]}
	aria-busy={busy}
>
	<div class="relative min-h-0 min-w-0 md:h-full">
		<section
			aria-label={label}
			inert={covered}
			class={[
				'min-w-0 md:h-full md:overflow-y-auto md:overscroll-contain',
				wide && 'pe-3',
				wide && notice && 'pb-16'
			]}
			data-inbox-list
		>
			{@render list()}
		</section>
		{#if !covered}
			<div
				class="z-20 md:absolute md:start-0 md:end-3 md:bottom-3 max-md:fixed max-md:inset-x-3 max-md:bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)]"
			>
				{@render notice?.()}
			</div>
		{/if}
	</div>
	{#if wide}
		<section
			aria-label={conversationLabel}
			class="flex min-h-0 min-w-0 flex-col border-s"
			data-inbox-conversation
		>
			{@render conversation()}
		</section>
		{#if aside}
			<section
				aria-label={m.preview_history()}
				class="flex min-h-0 min-w-0 flex-col border-s"
				data-inbox-history
			>
				{@render aside()}
			</section>
		{/if}
	{:else if open && phone.current}
		<Portal>
			<section
				aria-label={conversationLabel}
				class="fixed inset-x-0 top-0 z-40 flex h-dvh flex-col bg-background pt-[env(safe-area-inset-top)]"
				data-inbox-conversation
				{@attach visibleScreen}
			>
				{@render conversation()}
			</section>
		</Portal>
	{:else if open}
		<section
			aria-label={conversationLabel}
			class="absolute inset-0 z-10 flex flex-col bg-background"
			data-inbox-conversation
		>
			{@render conversation()}
		</section>
	{/if}
</div>
