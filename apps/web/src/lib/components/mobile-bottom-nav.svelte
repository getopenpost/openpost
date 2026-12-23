<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		canReviewInWorkspace,
		isConfinedApprover,
		isNavigationItemAvailable,
		isMoreNavigationRoute,
		isNavigationItemActive,
		mobileNavigation,
		primaryNavigation
	} from '#lib/app-navigation.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import MobileMoreMenu from './mobile-more-menu.svelte';
	import { publicationView } from '#lib/stores/publication-view.svelte.ts';

	const confined = $derived(isConfinedApprover(workspaceCtx.currentWorkspace));
	const items = $derived(
		confined
			? primaryNavigation.filter((item) =>
					isNavigationItemAvailable(item, workspaceCtx.currentWorkspace)
				)
			: workspaceCtx.currentWorkspace?.can_edit
				? mobileNavigation
				: [
						...mobileNavigation.filter((item) => item.id !== 'new'),
						...primaryNavigation.filter(
							(item) =>
								item.id ===
								(canReviewInWorkspace(workspaceCtx.currentWorkspace) ? 'review' : 'analytics')
						)
					]
	);
	let moreMenuOpen = $state(false);
	let moreMenuContent = $state<HTMLDivElement | null>(null);

	function focusMoreMenuOnOpen(event: Event) {
		if (!moreMenuContent) return;
		event.preventDefault();
		// Floating-layer setup must not replace a keyboard choice made while opening.
		if (!moreMenuContent.contains(moreMenuContent.ownerDocument.activeElement)) {
			moreMenuContent.focus({ preventScroll: true });
		}
	}
	const pathname = $derived(String(page.url.pathname));

	// Not in TypeScript's DOM library yet.
	type CloseWatcherWindow = Window & {
		CloseWatcher?: new () => { onclose: (() => void) | null; destroy(): void };
	};

	// Android's Back closes the sheet before it leaves the page.
	$effect(() => {
		const { CloseWatcher } = window as CloseWatcherWindow;
		if (!moreMenuOpen || !CloseWatcher) return;
		const watcher = new CloseWatcher();
		watcher.onclose = () => (moreMenuOpen = false);
		return () => watcher.destroy();
	});

	function iconFor(id: (typeof items)[number]['id']): ThemeIconRole {
		switch (id) {
			case 'analytics':
				return 'analytics';
			case 'communications':
				return 'communications';
			case 'publications':
				return 'publications';
			case 'review':
				return 'check';
			default:
				return 'add';
		}
	}

	function labelFor(id: (typeof items)[number]['id']) {
		switch (id) {
			case 'analytics':
				return m.common_analytics();
			case 'new':
				return m.sidebar_new();
			case 'communications':
				return m.common_inbox();
			case 'publications':
				return m.common_posts();
			case 'review':
				return m.nav_review();
			default:
				return '';
		}
	}

	const moreActive = $derived(isMoreNavigationRoute(pathname, items));

	// Destinations are links; New is an action that starts a fresh post first.
	function startNewPost() {
		if (!ui.startNewPost() || pathname === '/') return;
		void goto(resolveAppPath('/'));
	}
</script>

<nav
	data-slot="mobile-bottom-nav"
	class="fixed inset-x-0 bottom-0 z-30 border-t bg-background/96 px-1 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
	aria-label={m.sidebar_primary_navigation()}
>
	<ul class="grid min-h-[calc(var(--mobile-bottom-nav-height)-0.6rem)] grid-flow-col gap-0.5">
		{#each items as item (item.id)}
			{@const icon = iconFor(item.id)}
			{@const active = isNavigationItemActive(item, pathname)}
			<li class="min-w-[44px]">
				{#if item.id === 'new'}
					<button
						type="button"
						class="flex min-h-[var(--theme-touch-target)] w-full flex-col items-center justify-center gap-0.5 rounded-md text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
						onclick={startNewPost}
						aria-label={m.common_new_post()}
					>
						<ThemeIcon role="add" class="size-5" />
						<span dir="auto" class="max-w-full truncate text-xs leading-none font-medium"
							>{labelFor(item.id)}</span
						>
					</button>
				{:else}
					<a
						href={resolveAppPath(item.id === 'publications' ? publicationView.href : item.href)}
						data-theme-navigation-item
						data-active={active}
						data-cuelume-toggle="select"
						class={[
							'flex min-h-[var(--theme-touch-target)] w-full flex-col items-center justify-center gap-0.5 rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
							active ? 'text-foreground' : 'text-muted-foreground'
						]}
						aria-current={active ? 'page' : undefined}
					>
						<ThemeIcon role={icon} class="size-5" />
						<span dir="auto" class="max-w-full truncate text-xs leading-none font-medium"
							>{labelFor(item.id)}</span
						>
					</a>
				{/if}
			</li>
		{/each}
		<li class="min-w-[44px]">
			<DropdownMenu.Root bind:open={moreMenuOpen}>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							data-theme-navigation-item
							data-active={moreActive}
							class={[
								'flex min-h-[var(--theme-touch-target)] w-full flex-col items-center justify-center gap-0.5 rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
								moreActive ? 'text-foreground' : 'text-muted-foreground'
							]}
							aria-current={moreActive ? 'page' : undefined}
						>
							<ThemeIcon role="menu" class="size-5" />
							<span dir="auto" class="max-w-full truncate text-xs leading-none font-medium"
								>{m.sidebar_more()}</span
							>
						</button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.SheetContent
					bind:ref={moreMenuContent}
					onOpenAutoFocus={focusMoreMenuOnOpen}
					onCloseAutoFocus={(event) => {
						if (moreMenuOpen) event.preventDefault();
					}}
				>
					<MobileMoreMenu
						onNavigate={() => {
							moreMenuOpen = false;
						}}
					/>
				</DropdownMenu.SheetContent>
			</DropdownMenu.Root>
		</li>
	</ul>
</nav>
