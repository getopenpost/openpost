<script lang="ts">
	import { isHostedEdition } from '#lib/edition.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { get } from 'svelte/store';
	import { afterNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import SettingsNavigation from '#lib/components/settings-navigation.svelte';
	import WorkspaceDeleteDialog from '#lib/components/workspace-delete-dialog.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import {
		isOwnerTab,
		getSettingsDestination,
		normalizeSettingsTab,
		ownsAnyOrganization,
		settingsTabRedirect,
		type SettingsAccess,
		type SettingsTabID
	} from '#lib/settings-navigation.ts';
	import {
		getSettingsInitialLoadPlan,
		provideSettingsInitialLoadBoundary
	} from '#lib/settings-initial-load.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import SaveIndicator from '#lib/components/save-indicator.svelte';
	import { SettingsAutosave, setSettingsAutosave } from '#lib/settings-autosave.svelte.ts';

	import type { OwnerView } from '#lib/components/settings/owner/Console.svelte';

	const loadOwner = () => import('#lib/components/settings/owner/Console.svelte');
	const settingsPanelLoaders = {
		profile: () => import('#lib/components/settings/ProfileSettingsTab.svelte'),
		preferences: () => import('#lib/components/settings/PreferencesSettingsTab.svelte'),
		notifications: () => import('#lib/components/notification-preferences.svelte'),
		security: () => import('#lib/components/settings/SecuritySettingsTab.svelte'),
		developer: () => import('#lib/components/settings/DeveloperSettingsTab.svelte'),
		general: () => import('#lib/components/settings/WorkspacePreferencesSettings.svelte'),
		brand: () => import('#lib/components/settings/BrandSettingsTab.svelte'),
		appearance: () => import('#lib/components/themes/theme-appearance-settings.svelte'),
		accounts: () => import('#lib/components/account-management.svelte'),
		reposts: () => import('#lib/components/repost-automation-settings.svelte'),
		schedule: () => import('#lib/components/settings/ScheduleSettingsTab.svelte'),
		members: () => import('#lib/components/workspace-team-settings.svelte'),
		people: () => import('#lib/components/organization-people-settings.svelte'),
		branding: () => import('#lib/components/settings/OrganizationBrandingSettings.svelte'),
		plan: () => import('#lib/components/settings/BillingSettingsTab.svelte'),
		sso: () => import('#lib/components/organization-sso-settings.svelte'),
		audit: () => import('#lib/components/organization-audit-settings.svelte'),
		ownership: () => import('#lib/components/organization-ownership-settings.svelte'),
		owner: loadOwner,
		'owner-customers': loadOwner,
		'owner-inbox': loadOwner,
		'owner-feedback': loadOwner,
		'owner-issues': loadOwner,
		'owner-billing': loadOwner,
		'owner-coupons': loadOwner,
		'owner-activity': loadOwner,
		instance: () => import('#lib/components/settings/InstanceSettingsTab.svelte'),
		configuration: () => import('#lib/components/instance-configuration.svelte'),
		'ai-prompts': () => import('#lib/components/instance-ai-prompts.svelte'),
		users: () => import('#lib/components/instance-admin-users.svelte'),
		'instance-audit': () => import('#lib/components/organization-audit-settings.svelte')
	} satisfies Record<SettingsTabID, () => Promise<object>>;

	type SettingsPanels = {
		[Key in keyof typeof settingsPanelLoaders]?: Awaited<
			ReturnType<(typeof settingsPanelLoaders)[Key]>
		>;
	};
	let panels = $state.raw<SettingsPanels>({});
	let panelFailure = $state<{ tab: SettingsTabID; message: string } | null>(null);
	const pendingPanels = new Set<SettingsTabID>();
	const authState = $derived($auth);
	// Hosted (Paddle) billing has no meaning on self-hosted instances: the
	// server only renders the openpost-edition meta tag for cloud, so its
	// absence means this is self-hosted and the Plan & usage tab stays hidden.
	// Default to visible during SSR so hosted renders do not flash.
	const showHostedBilling = typeof document === 'undefined' || isHostedEdition();
	const settingsAccess: SettingsAccess = $derived({
		instanceAdmin: Boolean(authState.user?.is_admin),
		cloudOwner: Boolean(authState.user?.is_cloud_owner),
		hostedBilling: showHostedBilling,
		workspace: workspaceCtx.currentWorkspace,
		workspaceLoading: workspaceCtx.loading,
		ownsAnyOrganization: ownsAnyOrganization(workspaceCtx.workspaces)
	});
	const requestedTab = $derived(
		page.url.searchParams.get('tab') || page.url.hash.replace(/^#/, '') || null
	);
	// Preserve existing links from Instance users to a specific customer.
	const legacyCustomer = $derived(
		requestedTab === 'owner' && page.url.searchParams.get('section') === 'customers'
	);
	const activeSettingsTab = $derived(
		normalizeSettingsTab(legacyCustomer ? 'owner-customers' : requestedTab, settingsAccess)
	);

	let ownerJump = $state.raw<{ key: string; actor: string; view: OwnerView }>();
	function openOwner(view: OwnerView) {
		const key = crypto.randomUUID();
		ownerJump = { key, actor: authState.user?.id ?? '', view };
		void goto(resolve('/settings') + '?tab=' + view.tab, { state: { ownerJump: key } });
	}
	// A prepared reply is for this visit only. Do not replay it on browser Forward.
	afterNavigate(({ shallow }) => {
		if (!shallow && ownerJump?.key !== page.state.ownerJump) ownerJump = undefined;
	});

	const ownerView = $derived.by((): OwnerView | undefined => {
		if (!settingsAccess.cloudOwner || !isOwnerTab(activeSettingsTab)) return;
		// Read the handoff only after the router switches pages, never while leaving a draft.
		const jump = untrack(() => ownerJump);
		if (
			jump &&
			jump.key === page.state.ownerJump &&
			jump.actor === authState.user?.id &&
			jump.view.tab === activeSettingsTab
		)
			return jump.view;
		return {
			tab: activeSettingsTab,
			userId: legacyCustomer ? (page.url.searchParams.get('user') ?? undefined) : undefined
		};
	});
	// With no room for the rail, Settings opens on its list and each panel leads back to it.
	const railFits = new MediaQuery('min-width: 80rem', true);
	const showIndex = $derived(!railFits.current && !requestedTab);
	// Accounts and Reposts live outside Settings now; old links redirect.
	const activeTabRedirect = $derived(settingsTabRedirect(activeSettingsTab, page.url));
	$effect(() => {
		if (activeTabRedirect) void goto(resolveAppPath(activeTabRedirect), { replaceState: true });
	});
	const panelError = $derived(panelFailure?.tab === activeSettingsTab ? panelFailure.message : '');

	$effect(() => {
		const tab = activeSettingsTab;
		if (activeTabRedirect || showIndex) return;
		for (const entry of [tab]) {
			if (panels[entry] || pendingPanels.has(entry) || panelError) continue;
			pendingPanels.add(entry);
			void settingsPanelLoaders[entry]()
				.then((module) => {
					if (active) panels = { ...panels, [entry]: module };
				})
				.catch(() => {
					if (active) panelFailure = { tab, message: m.settings_panel_load_failed() };
				})
				.finally(() => {
					pendingPanels.delete(entry);
				});
		}
	});

	const autosave = setSettingsAutosave(new SettingsAutosave());

	let destructiveDialogOpen = $state(false);
	let workspaceDeletionRequestSequence = 0;
	let active = true;

	onDestroy(() => {
		autosave.dispose();
		active = false;
		workspaceDeletionRequestSequence += 1;
	});

	const activeSettingsDestination = $derived(getSettingsDestination(activeSettingsTab));
	const settingsLoadingVariant = $derived(activeSettingsDestination.loadingVariant);
	const workspaceSettingsRequired = $derived(
		activeSettingsTab === 'general' || activeSettingsTab === 'schedule'
	);
	const settingsInitialLoadPlan = $derived(
		getSettingsInitialLoadPlan(activeSettingsTab, {
			userID: authState.user?.id ?? '',
			workspaceID: workspaceCtx.currentWorkspace?.id ?? '',
			organizationID: workspaceCtx.currentWorkspace?.organization_id ?? '',
			preferredOrganizationID: page.url.searchParams.get('organization') ?? '',
			canEditQueue: workspaceCtx.currentWorkspace?.can_edit ?? false
		})
	);
	const settingsInitialLoad = provideSettingsInitialLoadBoundary(() => settingsInitialLoadPlan);
	const workspaceSettingsInitialLoading = $derived(
		workspaceSettingsRequired &&
			!workspaceCtx.settingsError &&
			(!workspaceCtx.currentWorkspace || workspaceCtx.settingsLoading)
	);
	const settingsLoading = $derived(
		!showIndex &&
			!panelError &&
			(!panels[activeSettingsTab] || workspaceSettingsInitialLoading || settingsInitialLoad.loading)
	);

	$effect.pre(() => settingsInitialLoad.activate(settingsInitialLoadPlan));

	// A search result or a deep link names its setting in the hash. Its panel may
	// still be reading, so keep looking for a moment.
	let landedURL: unknown;
	$effect(() => {
		const url = page.url;
		const id = page.url.searchParams.has('tab') ? decodeURIComponent(url.hash.slice(1)) : '';
		if (!id || settingsLoading || landedURL === url) return;
		landedURL = url;
		let tries = 0;
		let timer: ReturnType<typeof setTimeout>;
		let found: HTMLElement | null = null;
		const look = () => {
			const target = document.getElementById(id);
			if (!target) {
				if (++tries < 20) timer = setTimeout(look, 100);
				return;
			}
			const block = target.matches('h2, h3, h4') ? target.closest<HTMLElement>('div') : null;
			found =
				target.closest<HTMLElement>('[data-slot="setting-row"]') ??
				(block && block.closest('section') === target.closest('section') ? block : target);
			found.scrollIntoView({ block: 'center' });
			if (target.matches('input, button, a, [tabindex]')) target.focus({ preventScroll: true });
			found.dataset.settingFound = '';
			timer = setTimeout(() => delete found?.dataset.settingFound, 1600);
		};
		timer = setTimeout(look);
		return () => {
			clearTimeout(timer);
			delete found?.dataset.settingFound;
		};
	});

	async function refreshMembershipBootstrap() {
		const actorID = authState.user?.id ?? '';
		const projection = auth.captureUserProjection(actorID);
		if (!projection) return;
		const bootstrap = await workspaceCtx.loadWorkspaces();
		if (authState.user?.id === actorID) auth.projectBootstrap(bootstrap, projection);
	}

	async function deleteCurrentWorkspace(
		workspaceID: string,
		confirmation: {
			confirmName: string;
			currentPassword: string;
			reauthGrant?: string;
		}
	) {
		const actorID = get(auth).user?.id ?? '';
		if (!actorID) return false;
		const requestSequence = ++workspaceDeletionRequestSequence;
		const isCurrentRequest = () =>
			active &&
			requestSequence === workspaceDeletionRequestSequence &&
			get(auth).user?.id === actorID;
		const projected = await workspaceCtx.deleteWorkspace(workspaceID, confirmation);
		if (!projected) return false;
		showToast(m.workspace_delete_success());
		// Deleting the current workspace shrinks the workspace list, which flips the
		// layout's workspace access key and remounts this page through its onboarding
		// loading gate before this continuation resumes. The remount clears `active`,
		// so a remounted page that still shows the deleted workspace must navigate
		// home. A user who navigated elsewhere mid-flight is left alone.
		const showingDeletedWorkspace =
			page.url.pathname === resolveAppPath('/settings') &&
			page.url.searchParams.get('workspace') === workspaceID;
		if (!isCurrentRequest() && !showingDeletedWorkspace) return false;
		await goto(resolve('/'));
		return true;
	}
</script>

<svelte:head>
	<title
		>{appBranding.title(
			showIndex
				? m.common_settings()
				: m.settings_section_page_title({ section: activeSettingsDestination.label })
		)}</title
	>
</svelte:head>

<div class="settings-page" data-index={showIndex || undefined}>
	<PageContainer
		title={showIndex ? m.common_settings() : activeSettingsDestination.label}
		loading={settingsLoading}
		loadingMessage={workspaceSettingsInitialLoading
			? m.settings_loading_workspace()
			: m.common_loading()}
		loadingLayout="settings"
		loadingVariant={settingsLoadingVariant}
		loadingItems={8}
		mountWhileLoading
		headerActionLayout="inline"
	>
		{#snippet actions()}
			<SaveIndicator
				saving={autosave.saving}
				saved={autosave.saved}
				savingLabel={m.common_saving()}
				savedLabel={m.image_editor_saved()}
				testId="settings-autosave-status"
			/>
		{/snippet}
		{#snippet navigation()}
			<SettingsNavigation
				active={activeSettingsTab}
				access={settingsAccess}
				layout={railFits.current ? 'rail' : showIndex ? 'index' : 'back'}
			/>
		{/snippet}
		<div class="min-w-0 space-y-8">
			{#if showIndex}
				<!-- The navigation above is the page. -->
			{:else if panelError}
				<InlineNotice tone="error" message={panelError}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => window.location.reload()}
							>{m.common_refresh()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if workspaceSettingsRequired && workspaceCtx.settingsError && activeSettingsTab !== 'audit'}
				<InlineNotice tone="error" message={m.settings_workspace_load_failed()}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void workspaceCtx.loadSettings()}>
							{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else}
				<div class="min-w-0 space-y-8">
					{#if workspaceSettingsRequired && workspaceCtx.settingsBackgroundError}
						<InlineNotice tone="warning" message={m.settings_workspace_load_failed()}>
							{#snippet actions()}
								<Button
									variant="outline"
									size="sm"
									onclick={() => void workspaceCtx.loadSettings()}
								>
									{m.common_retry()}
								</Button>
							{/snippet}
						</InlineNotice>
					{/if}

					<div class={['min-w-0 space-y-6', !activeSettingsDestination.wide && 'max-w-[42.5rem]']}>
						{#if activeSettingsTab === 'profile'}
							{#if panels['profile']}
								{@const ProfileSettingsTab = panels['profile'].default}
								<ProfileSettingsTab />
							{/if}
						{:else if activeSettingsTab === 'preferences'}
							{#if panels['preferences']}
								{@const PreferencesSettingsTab = panels['preferences'].default}
								<PreferencesSettingsTab />
							{/if}
						{:else if activeSettingsTab === 'notifications'}
							{#if panels['notifications']}
								{@const NotificationPreferences = panels['notifications'].default}
								<NotificationPreferences
									workspaceID={workspaceCtx.currentWorkspace?.id ?? ''}
									workspaceName={workspaceCtx.currentWorkspace?.name ?? ''}
								/>
							{/if}
						{:else if activeSettingsTab === 'security'}
							{#if panels['security']}
								{@const SecuritySettingsTab = panels['security'].default}
								<SecuritySettingsTab />
							{/if}
						{:else if activeSettingsTab === 'developer'}
							{#if panels['developer']}
								{@const DeveloperSettingsTab = panels['developer'].default}
								<DeveloperSettingsTab />
							{/if}
						{:else if activeSettingsTab === 'general'}
							{#if panels['general']}
								{@const WorkspacePreferencesSettings = panels['general'].default}
								<WorkspacePreferencesSettings onDelete={() => (destructiveDialogOpen = true)} />
							{/if}
						{:else if activeSettingsTab === 'brand'}
							{#if panels['brand']}
								{@const BrandSettingsTab = panels['brand'].default}
								<BrandSettingsTab workspaceID={workspaceCtx.currentWorkspace?.id ?? ''} active />
							{/if}
						{:else if activeSettingsTab === 'appearance'}
							{#if panels['appearance']}
								{@const ThemeAppearanceSettings = panels['appearance'].default}
								<ThemeAppearanceSettings />
							{/if}
						{:else if activeSettingsTab === 'schedule'}
							{#if panels['schedule']}
								{@const ScheduleSettingsTab = panels['schedule'].default}
								<ScheduleSettingsTab />
							{/if}
						{:else if activeSettingsTab === 'members'}
							{#if panels['members']}
								{@const WorkspaceTeamSettings = panels['members'].default}
								<WorkspaceTeamSettings
									workspaceID={workspaceCtx.currentWorkspace?.id ?? ''}
									organizationID={workspaceCtx.currentWorkspace?.organization_id ?? ''}
									currentUserID={authState.user?.id ?? ''}
									active
									onMembershipChanged={refreshMembershipBootstrap}
								/>
							{/if}
						{:else if activeSettingsTab === 'people'}
							{#if panels['people']}
								{@const OrganizationPeopleSettings = panels['people'].default}
								<OrganizationPeopleSettings
									organizationID={workspaceCtx.currentWorkspace?.organization_id ?? ''}
									currentUserID={authState.user?.id ?? ''}
									active
								/>
							{/if}
						{:else if activeSettingsTab === 'branding'}
							{#if panels['branding']}
								{@const OrganizationBrandingSettings = panels['branding'].default}
								<OrganizationBrandingSettings />
							{/if}
						{:else if activeSettingsTab === 'plan'}
							{#if panels['plan']}
								{@const BillingSettingsTab = panels['plan'].default}
								<BillingSettingsTab />
							{/if}
						{:else if activeSettingsTab === 'sso'}
							{#if panels['sso']}
								{@const OrganizationSSOSettings = panels['sso'].default}
								<OrganizationSSOSettings
									organizationID={workspaceCtx.currentWorkspace?.organization_id ?? ''}
									active
								/>
							{/if}
						{:else if activeSettingsTab === 'audit'}
							{#if panels['audit']}
								{@const OrganizationAuditSettings = panels['audit'].default}
								<OrganizationAuditSettings
									organizationID={workspaceCtx.currentWorkspace?.organization_id ?? ''}
									active
								/>
							{/if}
						{:else if activeSettingsTab === 'ownership'}
							{#if panels['ownership']}
								{@const OrganizationOwnershipSettings = panels['ownership'].default}
								<OrganizationOwnershipSettings
									preferredOrganizationID={page.url.searchParams.get('organization') ?? ''}
									currentUserID={authState.user?.id ?? ''}
									active
									onDeleted={() => goto(resolve('/'))}
								/>
							{/if}
						{:else if ownerView}
							{@const ownerPanel = panels[ownerView.tab]}
							{#if ownerPanel}
								{@const OwnerConsole = ownerPanel.default}
								{#key [authState.user?.id, ownerView.tab, page.state.ownerJump, legacyCustomer && ownerView.userId].join(':')}<OwnerConsole
										view={ownerView}
										onNavigate={openOwner}
									/>{/key}
							{/if}
						{:else if authState.user?.is_admin && activeSettingsTab === 'instance'}
							{#if panels['instance']}
								{@const InstanceSettingsTab = panels['instance'].default}
								<InstanceSettingsTab
									hosted={showHostedBilling}
									userID={authState.user?.id ?? ''}
									active
								/>
							{/if}
						{:else if authState.user?.is_admin && activeSettingsTab === 'configuration'}
							{#if panels['configuration']}
								{@const InstanceConfiguration = panels['configuration'].default}
								<InstanceConfiguration active />
							{/if}
						{:else if authState.user?.is_admin && activeSettingsTab === 'ai-prompts'}
							{#if panels['ai-prompts']}
								{@const InstanceAIPrompts = panels['ai-prompts'].default}
								<InstanceAIPrompts active />
							{/if}
						{:else if authState.user?.is_admin && activeSettingsTab === 'users'}
							{#if panels['users']}
								{@const InstanceAdminUsers = panels['users'].default}
								<InstanceAdminUsers />
							{/if}
						{:else if authState.user?.is_admin && activeSettingsTab === 'instance-audit'}
							{#if panels['instance-audit']}
								{@const OrganizationAuditSettings = panels['instance-audit'].default}
								<OrganizationAuditSettings organizationID="" active instanceWide />
							{/if}
						{/if}
					</div>
				</div>
			{/if}
		</div>
	</PageContainer>
</div>

<WorkspaceDeleteDialog
	bind:open={destructiveDialogOpen}
	workspaceID={workspaceCtx.currentWorkspace?.id ?? ''}
	workspaceName={workspaceCtx.currentWorkspace?.name ?? ''}
	hasPassword={Boolean(authState.user?.password_usable)}
	onConfirm={deleteCurrentWorkspace}
/>

<style>
	/* Phones and tablets: the way back sits above the title. */
	@media (max-width: 79.999rem) {
		.settings-page:not([data-index]) :global([data-slot='page-navigation']) {
			order: -1;
			margin-block-end: calc(var(--theme-space) * -3);
		}
	}

	/* The setting a search result opened, marked once so the eye finds it. */
	.settings-page :global([data-setting-found]) {
		margin-inline: -0.625rem;
		padding-inline: 0.625rem;
		border-radius: var(--theme-radius-sm);
		animation: setting-found 1.6s ease-out;
	}

	@keyframes -global-setting-found {
		from,
		40% {
			background: color-mix(in oklab, var(--primary) 9%, transparent);
		}
	}

	/* Desktop: a left rail beside the panel. The rail stays mounted outside the
	   content loading boundary, so it remains usable while a panel loads. The
	   breakpoint matches the navigation's rail switch: below it the app sidebar
	   plus a rail would leave the panel too narrow. */
	@media (min-width: 80rem) {
		.settings-page :global([data-slot='page-container']) {
			display: grid;
			grid-template-columns: 13.5rem minmax(0, 1fr);
			grid-template-rows: auto 1fr;
			grid-template-areas:
				'nav header'
				'nav content';
			column-gap: 2.5rem;
			align-items: start;
		}

		.settings-page :global([data-slot='page-header']) {
			grid-area: header;
		}

		.settings-page :global([data-slot='page-navigation']) {
			grid-area: nav;
			position: sticky;
			top: 1.5rem;
		}

		.settings-page :global([data-slot='page-content']) {
			grid-area: content;
		}
	}
</style>
