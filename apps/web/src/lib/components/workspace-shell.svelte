<script lang="ts">
	import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
	import FeedbackIcon from './feedback-icon.svelte';
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import { ShellScroll } from '#lib/shell-scroll.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SidebarLeft from './sidebar-left.svelte';
	import MobileBottomNav from './mobile-bottom-nav.svelte';
	import NotificationBell from './notification-bell.svelte';
	import MobileWorkspaceSwitcher from './mobile-workspace-switcher.svelte';
	import BillingRecoveryNotice from './billing-recovery-notice.svelte';
	import { commandPalette } from './command-palette/palette-store.svelte';
	import ReleaseNotice from './release-notice.svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { releases } from '#lib/stores/releases.svelte.ts';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import FeedbackHost from './feedback-host.svelte';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import StartPostDrop from './start-post-drop.svelte';
	import DepartureChip from '#lib/departures/departure-chip.svelte';
	import IdeateHost from './post-builder/ideate-host.svelte';
	import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { trackOnScreenKeyboard } from '#lib/on-screen-keyboard.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { isConfinedApprover } from '#lib/app-navigation.ts';

	let { children }: { children: Snippet } = $props();
	const confined = $derived(isConfinedApprover(workspaceCtx.currentWorkspace));

	const releasePart = new OnDemand(
		() => import('./release-dialog.svelte'),
		() => releases.open,
		() => (releases.open = false)
	);
	let scroller = $state<HTMLDivElement | null>(null);
	const scroll = new ShellScroll();
	beforeNavigate(({ from, shallow }) => {
		if (scroller && from && !shallow) scroll.remember(from.url.href, scroller);
	});
	afterNavigate(({ type, from, to, shallow }) => {
		if (!scroller || !from || !to || shallow) return;
		if (type === 'popstate') scroll.restore(to.url.href, scroller);
		else if (from.url.pathname !== to.url.pathname) scroll.reset(scroller);
	});
	onDestroy(() => scroll.destroy());

	$effect(() => trackOnScreenKeyboard());
	$effect(() => releases.watch($auth.user?.id));

	$effect(() => {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		if (!workspaceId) return;
		untrack(() => void notificationInbox.ensureLoaded(workspaceId));
		return notificationInbox.startAutoRefresh(workspaceId);
	});
</script>

<a
	href="#main-content"
	class="fixed start-2 top-2 z-[100] -translate-y-24 rounded-md bg-background px-3 py-2 text-sm font-medium shadow-lg transition-transform focus:translate-y-0 focus:ring-2 focus:ring-ring focus:outline-none"
>
	{m.common_skip_to_content()}
</a>
<!-- Phones scroll the document so pull to refresh, tap to top and collapsing browser bars work;
	from md up the shell keeps a fixed frame and the content scrolls inside it. -->
<Sidebar.Provider
	data-document-scroll
	class="md:pt-[env(safe-area-inset-top)] max-md:h-auto max-md:min-h-svh"
	style="--mobile-bottom-nav-height: 3.5rem; --mobile-bottom-nav-clearance: calc(var(--mobile-bottom-nav-height) + env(safe-area-inset-bottom));"
>
	<SidebarLeft />
	<Sidebar.Inset
		id="main-content"
		tabindex={-1}
		class="pb-[var(--mobile-bottom-nav-clearance)] md:overflow-hidden md:pb-0"
	>
		<div
			data-keyboard-collapse
			class="sticky top-0 z-30 grid min-h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center border-b bg-background/96 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-md md:hidden"
		>
			<MobileWorkspaceSwitcher />
			{#if isHostedEdition()}
				<Button
					variant="ghost"
					size={ui.hasUnreadFounderMessage ? 'default' : 'icon'}
					multiline={ui.hasUnreadFounderMessage}
					class={ui.hasUnreadFounderMessage
						? 'col-span-full row-start-2 mb-1.5 min-h-11 gap-2 bg-action-focal/10 text-start text-foreground'
						: 'size-11'}
					aria-label={ui.hasUnreadFounderMessage ? m.founder_unread() : feedbackLabel()}
					onclick={() => openFeedback()}
				>
					<FeedbackIcon class="size-5" />
					{#if ui.hasUnreadFounderMessage}
						<span class="min-w-0 flex-1 wrap-anywhere">{m.founder_unread()}</span>
						<ThemeIcon role="chevron-right" class="size-4" />
					{/if}
				</Button>
			{/if}
			<div class="flex items-center">
				{#if !confined}
					<Button
						variant="ghost"
						size="icon"
						aria-label={m.common_search()}
						data-testid="mobile-search"
						onclick={() => commandPalette.open()}
					>
						<ThemeIcon role="search" class="size-5" />
					</Button>
				{/if}
				<NotificationBell />
			</div>
		</div>
		<ReleaseNotice mobile />
		{#if !confined}
			<BillingRecoveryNotice workspaceID={workspaceCtx.currentWorkspace?.id ?? ''} />
		{/if}
		<div bind:this={scroller} class="flex min-h-0 flex-1 flex-col md:overflow-auto">
			{@render children()}
		</div>
		<MobileBottomNav />
		<FeedbackHost />
		{#if releasePart.component}<releasePart.component />{/if}
		{#if !confined}<IdeateHost /><StartPostDrop /><DepartureChip />{/if}
	</Sidebar.Inset>
</Sidebar.Provider>
