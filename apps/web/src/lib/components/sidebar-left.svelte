<script lang="ts">
	import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
	import FeedbackIcon from './feedback-icon.svelte';
	import { isHostedEdition } from '#lib/edition.ts';
	import ReleaseNotice from './release-notice.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';
	import { publicationView } from '#lib/stores/publication-view.svelte.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { personInitials, workspaceInitials } from '#lib/workspace-initials.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { followNewPostLink, newPostHref } from '#lib/new-post-link.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		isBrowserHandledClick,
		isNavigationItemActive,
		isConfinedApprover,
		isNavigationItemAvailable,
		dailyNavigation,
		otherNavigation,
		primaryNavigation,
		type PrimaryNavigationItem
	} from '#lib/app-navigation.ts';
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Avatar from '@openpost/ui/components/avatar';
	import Logo from './Logo.svelte';
	import SidebarPlanner from './sidebar-planner.svelte';
	import SidebarUpNext from './sidebar-up-next.svelte';
	import AccountPreferencesMenu from './account-preferences-menu.svelte';
	import WorkspaceMenuItems from './workspace-menu-items.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Workspace } from '#lib/api/client.ts';
	import NotificationBell from './notification-bell.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { commandPalette } from '#lib/components/command-palette/palette-store.svelte.ts';
	import { formatShortcut, isApplePlatform } from '#lib/shortcuts.ts';
	import { formatUnreadBadge } from '#lib/query/inbox.ts';
	import { createNavigationCounts } from '#lib/query/navigation-counts.svelte.ts';
	import { navigationIcon, navigationLabel } from '#lib/navigation-presentation.ts';

	let authState = $derived($auth);
	let createWorkspaceOpen = $state(false);
	const createWorkspaceDialogPart = new OnDemand(
		() => import('./create-workspace-dialog.svelte'),
		() => createWorkspaceOpen,
		() => (createWorkspaceOpen = false)
	);
	let profileMenuOpen = $state(false);
	const sidebar = Sidebar.useSidebar();
	const currentPath = $derived(page.url.pathname);
	// The composer and post pages own the screen's one filled action, so New post steps back.
	const editingPost = $derived(currentPath === '/' || /^\/publications\/[^/]+$/.test(currentPath));

	const currentWorkspaceName = $derived(
		workspaceCtx.currentWorkspace?.name ?? m.common_select_workspace()
	);
	const currentWorkspaceAvatarURL = $derived(workspaceAvatarURL(workspaceCtx.currentWorkspace));
	const currentWorkspaceInitials = $derived(
		workspaceInitials(workspaceCtx.currentWorkspace?.name ?? 'Workspace')
	);
	const userDisplayName = $derived(
		authState.user?.display_name || authState.user?.email?.split('@')[0] || m.common_untitled_user()
	);
	const userAvatarURL = $derived(authState.user?.avatar_url ?? '');
	const userInitials = $derived(
		personInitials(authState.user?.display_name || authState.user?.email || userDisplayName)
	);
	const withPresentation = (item: PrimaryNavigationItem) => ({
		...item,
		label: navigationLabel(item.id),
		icon: navigationIcon(item.id)
	});
	const available = (items: readonly PrimaryNavigationItem[]) =>
		items
			.filter((item) => item.id !== 'ideas' || workspaceCtx.currentWorkspace?.can_edit)
			.filter((item) => isNavigationItemAvailable(item, workspaceCtx.currentWorkspace))
			.map(withPresentation);
	const dailyItems = $derived(available(dailyNavigation));
	const otherItems = $derived(available(otherNavigation));
	const footerItems = $derived(
		primaryNavigation
			.filter((item) => item.id === 'accounts' || item.id === 'settings')
			.filter((item) => isNavigationItemAvailable(item, workspaceCtx.currentWorkspace))
			.map(withPresentation)
	);
	const confined = $derived(isConfinedApprover(workspaceCtx.currentWorkspace));
	const counts = createNavigationCounts();
	const showPlanner = $derived(!confined && !sidebar.isMobile && sidebar.state === 'expanded');
	const showDrafts = $derived(
		showPlanner &&
			(currentPath === '/calendar'
				? sidebarPreferences.draftsOnCalendar
				: sidebarPreferences.draftsVisible)
	);

	function workspaceAvatarURL(workspace: Workspace | null | undefined) {
		return getAuthenticatedMediaURL(workspace?.avatar_url.trim() ?? '');
	}

	function openCreateWorkspace() {
		sidebar.setOpenMobile(false);
		createWorkspaceOpen = true;
	}

	// Programmatic navigation for the planner panels' own rows.
	function navigate(href: string) {
		sidebar.setOpenMobile(false);
		if (href === '/' && (!ui.startNewPost() || currentPath === '/')) return;
		void goto(navigationHref(href));
	}

	function navigationHref(href: string) {
		return resolveAppPath(href === '/publications' ? publicationView.href : href);
	}

	// Items are links, so new-tab clicks work; a plain click also closes the
	// phone sidebar and starts a fresh post for the composer item.
	function handleNavigationClick(event: MouseEvent, href: string) {
		if (isBrowserHandledClick(event)) return;
		sidebar.setOpenMobile(false);
		if (href === '/' && (!ui.startNewPost() || currentPath === '/')) event.preventDefault();
	}

	function handleNewPostClick(event: MouseEvent) {
		if (!isBrowserHandledClick(event)) sidebar.setOpenMobile(false);
		followNewPostLink(event, currentPath === '/');
	}

	const commandPaletteShortcut = formatShortcut('mod+k');

	function openCommandPalette() {
		sidebar.setOpenMobile(false);
		commandPalette.open();
	}

	function isSidebarNavigationItemActive(item: PrimaryNavigationItem) {
		return isNavigationItemActive(item, currentPath);
	}
</script>

{#snippet commandPaletteTooltip()}
	<span>{m.command_palette_open()}</span>
	<span class="text-background/70 tabular-nums">{commandPaletteShortcut}</span>
{/snippet}

{#snippet navigationRows(items: ReturnType<typeof withPresentation>[], quiet: boolean)}
	{#each items as item (item.id)}
		<Sidebar.MenuItem>
			{@const active = isSidebarNavigationItemActive(item)}
			{@const badge = counts.count(item.id)}
			{@const label = counts.label(item.id)}
			<Sidebar.MenuButton
				isActive={active}
				class={[
					'text-sm [@media(pointer:coarse)]:h-11',
					quiet
						? 'h-8 font-normal text-sidebar-foreground/75 data-active:text-sidebar-accent-foreground'
						: 'h-9 font-medium'
				]}
				tooltipContent={label}
				onclick={(event) => handleNavigationClick(event, item.href)}
			>
				{#snippet child({ props })}
					<a
						{...props}
						href={navigationHref(counts.href(item))}
						aria-current={active ? 'page' : undefined}
						aria-label={badge > 0 ? label : undefined}
					>
						<span class="relative inline-flex">
							<ThemeIcon role={item.icon} class="size-4" />
							{#if badge > 0}
								<span
									class="absolute -end-0.5 -top-0.5 hidden size-1.5 rounded-full bg-primary group-data-[collapsible=icon]:block"
									aria-hidden="true"
								></span>
							{/if}
						</span>
						<span>{item.label}</span>
					</a>
				{/snippet}
			</Sidebar.MenuButton>
			{#if badge > 0}
				<Sidebar.MenuBadge
					class={[
						'end-2 text-sidebar-foreground/70 [@media(pointer:coarse)]:top-3',
						quiet
							? 'peer-data-[size=default]/menu-button:top-1.5'
							: 'peer-data-[size=default]/menu-button:top-2'
					]}
					aria-hidden="true">{formatUnreadBadge(badge)}</Sidebar.MenuBadge
				>
			{/if}
		</Sidebar.MenuItem>
	{/each}
{/snippet}

<Sidebar.Root collapsible="icon" class="pt-[env(safe-area-inset-top)]" data-start-frame="sidebar">
	<Sidebar.Header class="gap-2 p-2" data-testid="app-sidebar">
		<div class="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
			<a
				href={resolveAppPath(confined ? '/publications' : '/today')}
				class="flex size-9 shrink-0 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
				aria-label={m.app_branding_home({ name: appBranding.profile.display_name })}
				data-testid="sidebar-home-brand"
			>
				{#if currentWorkspaceAvatarURL}
					<Avatar.Root class="size-7 rounded-md">
						<Avatar.Image src={currentWorkspaceAvatarURL} alt="" class="object-cover" />
						<Avatar.Fallback class="rounded-md bg-transparent">
							<Logo width={24} height={24} showText={false} decorative />
						</Avatar.Fallback>
					</Avatar.Root>
				{:else}
					<Logo width={24} height={24} showText={false} decorative />
				{/if}
			</a>
			<DropdownMenu.Root>
				<Tip
					label={sidebar.state === 'collapsed' ? currentWorkspaceName : ''}
					hint={sidebar.state === 'collapsed' ? m.sidebar_switch_workspace() : ''}
					side="right"
				>
					{#snippet trigger(tipProps)}
						<DropdownMenu.Trigger {...tipProps}>
							{#snippet child({ props })}
								<button
									{...props}
									type="button"
									class="flex min-h-9 min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 text-start group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center hover:bg-navigation-hover focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none data-[state=open]:bg-navigation-hover"
									aria-label={`${m.sidebar_switch_workspace()}: ${currentWorkspaceName}`}
									data-testid="workspace-menu-trigger"
								>
									{#if sidebar.state === 'collapsed' && currentWorkspaceAvatarURL}
										<!-- The home mark already shows the workspace image. -->
										<ThemeIcon role="chevron-down" class="size-4 text-sidebar-foreground/60" />
									{:else if sidebar.state === 'collapsed'}
										<Avatar.Root class="size-7 rounded-md">
											<Avatar.Fallback
												class="rounded-md bg-sidebar-accent text-xs font-semibold text-sidebar-foreground"
											>
												{currentWorkspaceInitials}
											</Avatar.Fallback>
										</Avatar.Root>
									{:else}
										<bdi class="min-w-0 flex-1 truncate text-sm font-semibold"
											>{currentWorkspaceName}</bdi
										>
										<ThemeIcon
											role="chevron-down"
											class="size-4 shrink-0 text-sidebar-foreground/60"
										/>
									{/if}
								</button>
							{/snippet}
						</DropdownMenu.Trigger>
					{/snippet}
				</Tip>
				<DropdownMenu.Content class="w-64" side="bottom" align="start" sideOffset={6}>
					<WorkspaceMenuItems
						onCreate={openCreateWorkspace}
						onSelect={() => sidebar.setOpenMobile(false)}
					/>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
			<NotificationBell />
		</div>

		{#if workspaceCtx.currentWorkspace?.can_edit}
			<Tip
				label={sidebar.state === 'collapsed' && !sidebar.isMobile ? m.common_new_post() : ''}
				side="right"
			>
				{#snippet trigger(tipProps)}
					<Button
						{...tipProps}
						href={newPostHref}
						variant={editingPost ? 'outline' : 'focal'}
						size="sm"
						class="w-full gap-2 group-data-[collapsible=icon]:px-0"
						aria-label={m.common_new_post()}
						data-testid="sidebar-new-post"
						onclick={handleNewPostClick}
					>
						<ThemeIcon role="compose" class="size-4" />
						{#if sidebar.state !== 'collapsed'}<span>{m.common_new_post()}</span>{/if}
					</Button>
				{/snippet}
			</Tip>
		{/if}
		{#if !confined}<Sidebar.Menu>
				<Sidebar.MenuItem>
					<Sidebar.MenuButton
						class="h-9 text-sm text-sidebar-foreground/70 [@media(pointer:coarse)]:h-11"
						tooltipContent={commandPaletteTooltip}
						aria-keyshortcuts={isApplePlatform() ? 'Meta+K' : 'Control+K'}
						data-testid="sidebar-command-palette"
						onclick={openCommandPalette}
					>
						<ThemeIcon role="search" class="size-4" />
						<span class="min-w-0 flex-1 truncate">{m.command_palette_open()}</span>
						<kbd
							dir="ltr"
							class="ms-auto shrink-0 font-sans text-xs text-sidebar-foreground/70 group-data-[collapsible=icon]:hidden"
							>{commandPaletteShortcut}</kbd
						>
					</Sidebar.MenuButton>
				</Sidebar.MenuItem>
			</Sidebar.Menu>{/if}
	</Sidebar.Header>

	<Sidebar.Content class="gap-3 overflow-y-auto px-2 py-2">
		<Sidebar.Group class="shrink-0 p-0">
			<Sidebar.GroupContent>
				<Sidebar.Menu class="gap-0.5" data-testid="sidebar-workspace-navigation">
					{@render navigationRows(dailyItems, false)}
					{#if otherItems.length > 0}<li class="h-2.5" aria-hidden="true"></li>{/if}
					{@render navigationRows(otherItems, true)}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
		<!-- Today already draws the queue. -->
		{#if showPlanner && currentPath !== '/today'}<SidebarUpNext
				compact={showDrafts}
				onNavigate={navigate}
			/>{/if}
		{#if showDrafts}<SidebarPlanner onNavigate={navigate} />{/if}
	</Sidebar.Content>

	<Sidebar.Footer class="p-2" data-testid="sidebar-workspace-footer">
		<Sidebar.Menu class="gap-0.5" data-testid="sidebar-footer-navigation">
			{@render navigationRows(footerItems, true)}
			{#if isHostedEdition()}
				{@const label = ui.hasUnreadFounderMessage ? m.founder_unread() : feedbackLabel()}
				<Sidebar.MenuItem>
					<Sidebar.MenuButton
						class={ui.hasUnreadFounderMessage
							? 'h-auto min-h-9 bg-action-focal/10 text-sm font-medium text-sidebar-foreground pointer-coarse:min-h-11'
							: 'h-9 text-sm text-sidebar-foreground/70 pointer-coarse:h-11'}
						tooltipContent={label}
						aria-label={label}
						onclick={() => openFeedback()}
					>
						<FeedbackIcon class="size-4" />
						<span
							class="min-w-0 wrap-anywhere whitespace-normal! group-data-[collapsible=icon]:hidden"
							>{label}</span
						>
					</Sidebar.MenuButton>
				</Sidebar.MenuItem>
			{/if}
		</Sidebar.Menu>
		<ReleaseNotice collapsed={sidebar.state === 'collapsed'} />
		<Sidebar.Menu data-testid="sidebar-secondary-navigation">
			<Sidebar.MenuItem>
				<DropdownMenu.Root bind:open={profileMenuOpen}>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Sidebar.MenuButton
								{...props}
								size="lg"
								class="data-[state=open]:bg-sidebar-accent"
								tooltipContent={m.sidebar_profile_appearance()}
								data-testid="profile-menu-trigger"
							>
								<Avatar.Root class="size-8 rounded-md">
									{#if userAvatarURL}<Avatar.Image src={userAvatarURL} alt={userDisplayName} />{/if}
									<Avatar.Fallback
										class="rounded-md bg-sidebar-accent text-xs font-semibold text-sidebar-foreground"
									>
										{userInitials}
									</Avatar.Fallback>
								</Avatar.Root>
								<div class="grid min-w-0 flex-1 text-start leading-tight">
									<span class="truncate text-ui-start text-sm font-medium" dir="auto"
										>{userDisplayName}</span
									>
									<span class="truncate text-ui-start text-xs text-sidebar-foreground/62" dir="ltr"
										>{authState.user?.email}</span
									>
								</div>
								<ThemeIcon
									role="more-horizontal"
									class="ms-auto size-4 text-sidebar-foreground/70"
								/>
							</Sidebar.MenuButton>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content
						class="w-72 max-w-[calc(100vw-1rem)]"
						side={sidebar.isMobile ? 'bottom' : 'right'}
						align="end"
						sideOffset={6}
					>
						<AccountPreferencesMenu
							onNavigate={() => {
								profileMenuOpen = false;
								sidebar.setOpenMobile(false);
							}}
						/>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</Sidebar.MenuItem>
		</Sidebar.Menu>
	</Sidebar.Footer>
	<Sidebar.Rail />
</Sidebar.Root>

{#if createWorkspaceDialogPart.component}
	<createWorkspaceDialogPart.component bind:open={createWorkspaceOpen} />
{/if}
