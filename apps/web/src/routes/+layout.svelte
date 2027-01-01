<script lang="ts">
	import { navigateTo, ownPath } from '#lib/leave-app.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import AppBrandingRuntime from '#lib/components/app-branding-runtime.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import './layout.css';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import PwaManager from '#lib/components/pwa-manager.svelte';
	import NavigationProgress from '#lib/components/navigation-progress.svelte';
	import { ModeWatcher } from 'mode-watcher';
	import { onMount, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { auth, registerAuthQueryAuthorizationBoundary } from '#lib/stores/auth.ts';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { markHealthyNavigation } from '../hooks.client';
	import { captureClientException, captureTelemetryPageView } from '@openpost/telemetry';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page } from '$app/state';
	import LanguageSwitcher from '#lib/components/language-switcher.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import AppLoading from '#lib/components/app-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import FeedbackHost from '#lib/components/feedback-host.svelte';
	import FounderNote from '#lib/components/founder-note.svelte';
	import AccountBar from '#lib/components/account-bar.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { provideUiMessages } from '@openpost/ui/messages';
	import { closeLayersOnBack, staysOnPage } from '#lib/back-to-close.svelte.ts';
	import { onboardingPathForPlan, paddleTransactionIDFromSearchParams } from '#lib/billing.ts';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import { feedbackDiagnostics } from '#lib/feedback-diagnostics.ts';
	import ConnectivityNotice from '#lib/components/connectivity-notice.svelte';
	import ConnectionWaiting from '#lib/components/connection-waiting.svelte';
	import { serverConnection } from '#lib/server-connection.svelte.ts';
	import { dropStartWriting, setStartWritingHidden } from '#lib/start-writing.ts';
	import { captureWebReauthGrant } from '#lib/auth/reauth.ts';
	import { client } from '#lib/api/client.ts';
	import { Toaster } from '@openpost/ui/components/sonner';
	import { setUnsavedChanges, UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';
	import { analyticsCookiesDescription, initializeAppTelemetry } from '#lib/telemetry.ts';
	import {
		confinedApproverRedirect,
		isConfinedApprover,
		isAppRouteInFamily,
		isEditorRoute,
		isOrganizationOwnershipSettingsRoute,
		isPlanRequired
	} from '#lib/app-navigation.ts';
	import TelemetryConsent from '@openpost/ui/components/telemetry-consent';
	import { onlineManager, QueryClientProvider } from '@tanstack/svelte-query';
	import { queryClient } from '#lib/query/client.ts';
	import { appBootstrapQueryOptions, type AppBootstrap } from '@openpost/query-catalog';
	import { appBootstrapQueryAPI } from '#lib/query/bootstrap.ts';
	import { rememberStartAnswers, restoreStartAnswers } from '#lib/start-answers.ts';
	import ThemeAppShell from '#lib/components/themes/theme-app-shell.svelte';
	import { createPublicationQueryInvalidationBridge } from '#lib/query/publication-invalidation.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';

	let { children } = $props();
	// Every API 401 settles through the signed-in session. The root layout registers it before any
	// page renders or queries, instead of the store doing it when imported, so importing the store
	// elsewhere never takes over the process-wide boundary.
	registerAuthQueryAuthorizationBoundary(auth);
	closeLayersOnBack();
	provideUiMessages({
		editor_add_mention: m.editor_add_mention,
		editor_search_characters: m.editor_search_characters,
		editor_permission_required: m.editor_permission_required,
		editor_rate_limited: m.editor_rate_limited,
		editor_mention_limit: m.editor_mention_limit,
		editor_mention_account_required: m.editor_mention_account_required,

		editor_mentions: m.common_mentions,
		editor_searching: m.editor_searching,
		editor_no_matches: m.account_picker_no_matches,
		editor_lookup_failed: m.editor_lookup_failed,
		editor_retry: m.common_retry,

		select_search: m.compose_search_options,
		select_no_results: m.workflows_no_match,
		calendar_next: m.calendar_next,
		calendar_previous: m.calendar_previous,
		calendar_label: m.common_calendar,
		common_close: m.common_close,
		common_toggle_sidebar: m.common_toggle_sidebar,
		common_mobile_sidebar_description: m.common_mobile_sidebar_description,
		common_sidebar: m.common_sidebar,
		chart_keyboard_help: m.chart_keyboard_help,
		chart_category: m.common_category,
		chart_series: m.chart_series,
		chart_spotlight: (label) => m.chart_spotlight({ label }),
		chart_slices: m.chart_slices,
		chart_value: m.common_value,
		chart_share: m.chart_share,
		chart_slice_keyboard_help: m.chart_slice_keyboard_help,
		chart_axis: m.chart_axis,
		chart_axis_keyboard_help: m.chart_axis_keyboard_help,
		chart_less: m.chart_less,
		chart_more: m.chart_more,
		chart_none: m.chart_none,
		chart_levels: m.chart_levels,
		chart_up_to: (value) => m.chart_up_to({ value }),
		chart_more_than: (value) => m.chart_more_than({ value }),
		chart_square_keyboard_help: m.chart_square_keyboard_help,
		// The shared color picker moved to @openpost/ui; keep its copy localized
		// with the translations the app already ships.
		color_picker_pick_from_screen: m.image_editor_pick_color,
		color_picker_brand_colors: m.image_editor_brand_colors,
		color_picker_document_colors: m.image_editor_document_colors,
		color_picker_recent_colors: m.image_editor_recent_colors,
		color_picker_hex_color: m.image_editor_hex_color,
		color_picker_hex_invalid: m.color_picker_hex_invalid,
		color_picker_hue: m.common_hue,
		color_picker_saturation: m.common_saturation,
		color_picker_lightness: m.image_editor_lightness,
		color_picker_opacity: m.common_opacity
	});
	const startTitle = appBranding.profile.display_name;
	const unsavedChanges = setUnsavedChanges(new UnsavedChangesContext());
	const publicationQueryInvalidationBridge = createPublicationQueryInvalidationBridge(queryClient);

	// In-app navigation away from unsaved work asks through the app's own
	// dialog. The navigation is cancelled first and replayed once the user
	// chooses to discard; closing the tab falls back to the browser prompt.
	let navigationConfirmed = false;
	/** Kept for `afterNavigate`, when the entries that tell are gone. */
	let staying = false;
	beforeNavigate((navigation) => {
		staying = staysOnPage(navigation);
		if (staying) return;

		if (navigationConfirmed) {
			navigationConfirmed = false;
			return;
		}
		if (!unsavedChanges.hasChanges || navigation.type === 'leave' || !navigation.to) return;
		const target = navigation.to.url;
		const delta = navigation.type === 'popstate' ? navigation.delta : undefined;
		const { willUnload } = navigation;
		navigation.cancel();
		void unsavedChanges.confirmDiscard().then((discard) => {
			if (!discard) return;
			navigationConfirmed = true;
			if (delta) history.go(delta);
			else if (willUnload) navigateTo(target.href);
			else void goto(ownPath(target));
		});
	});

	afterNavigate((navigation) => {
		// Used once: the router skips `beforeNavigate` for a navigation that overtakes another.
		const stayed = staying;
		staying = false;
		if (navigation.shallow && (stayed || navigation.type === 'goto')) return;

		captureTelemetryPageView(navigation.to?.route.id ?? '/unknown');
		if (page.status < 400) markHealthyNavigation();
	});

	function warnBeforeUnload(event: BeforeUnloadEvent) {
		if (!unsavedChanges.hasChanges) return;
		event.preventDefault();
		event.returnValue = '';
	}

	// Mirror dirty state for chunk recovery: hooks.client has no access to
	// this Svelte context, so an automatic import reload must never fire while
	// the marker reports unsaved work. Recording and exports register here.
	$effect(() => {
		const dirty = unsavedChanges.hasChanges;
		if (typeof document !== 'undefined') {
			document.documentElement.dataset.unsavedChanges = dirty ? '1' : '0';
		}
	});

	let authState = $derived($auth);
	let currentPath = $derived(page.url.pathname);
	$effect(() => {
		if (isEditorRoute(currentPath)) document.documentElement.dataset.density = 'editor';
		else delete document.documentElement.dataset.density;
	});
	let isPreviewRoute = $derived(currentPath === '/preview');
	let isPublicProfileRoute = $derived(currentPath.startsWith('/u/'));
	$effect(() => {
		if (!isPublicProfileRoute || authState.isLoading || !authState.isAuthenticated) return;
		const actorID = authState.user?.id;
		// Public profiles skip onboarding, but signed-in viewers still use their workspace theme.
		void untrack(() =>
			workspaceCtx.initialize(undefined, {
				selectionIsCurrent: () => authState.user?.id === actorID
			})
		).catch(() => {
			// Public content remains available when the viewer's workspace cannot load.
		});
	});
	let isErrorRoute = $derived(page.status >= 400);
	let isManagedEdition = $state(false);
	const publicRoutes = [
		'/login',
		'/register',
		'/verify-email',
		'/forgot-password',
		'/reset-password',
		'/account-deleted',
		'/preview',
		'/invite',
		'/impersonate',
		'/cli/authorize',
		'/oauth/authorize',
		'/oauth/x-messaging',
		'/accounts/mastodon/callback',
		'/accounts/callback'
	];

	const standaloneRoutes = [
		'/approve',
		'/connect',
		'/draft-import',
		'/onboarding',
		'/onboarding/website',
		'/checkout',
		'/verify-email',
		'/legal-acceptance',
		'/preview',
		'/account-deleted',
		'/invite',
		'/ownership-transfer',
		'/impersonate',
		'/cli/authorize',
		'/oauth/authorize',
		'/oauth/x-messaging',
		'/accounts/mastodon/callback',
		'/accounts/callback'
	];

	const isWorkflowEditor = $derived(/^\/workflows\/[0-9a-f-]+$/.test(currentPath));
	let isStandaloneRoute = $derived(
		isWorkflowEditor ||
			standaloneRoutes.includes(currentPath) ||
			isErrorRoute ||
			isPublicProfileRoute ||
			currentPath === '/image-editor' ||
			currentPath.startsWith('/image-editor/') ||
			['/video-editor', '/quick-cut', '/record'].some(
				(route) => currentPath === route || currentPath.startsWith(`${route}/`)
			)
	);
	const finePointer = new MediaQuery('(pointer: fine)', true);
	// Pages of the workspace open with the answers this browser kept, and the server confirms them.
	let unconfirmedWorkspaceID = $state('');
	// A remembered session is confirmed first, because without one the sign-in page opens instead.
	const sessionExpired = $derived(authState.sessionExpired && !unconfirmedWorkspaceID);
	let SessionExpiredDialog = $state<
		typeof import('#lib/components/session-expired-dialog.svelte').default | null
	>(null);
	$effect(() => {
		if (!sessionExpired || SessionExpiredDialog) return;
		void import('#lib/components/session-expired-dialog.svelte').then((module) => {
			SessionExpiredDialog = module.default;
		});
	});
	let WorkspaceShell = $state<
		typeof import('#lib/components/workspace-shell.svelte').default | null
	>(null);
	let shellLoadFailed = $state(false);
	let shellLoadRequested = false;
	$effect(() => {
		if (!authState.isAuthenticated || isStandaloneRoute || shellLoadRequested) return;
		shellLoadRequested = true;
		// The page asks for its composer only once the shell shows it. Both download together.
		if (currentPath === '/') void import('#lib/components/compose-shell.svelte').catch(() => {});
		void import('#lib/components/workspace-shell.svelte')
			.then((module) => {
				WorkspaceShell = module.default;
			})
			.catch((error) => {
				shellLoadFailed = true;
				captureClientException(error, { error_boundary: 'workspace_shell' });
			});
	});
	// Signed-in and editing surfaces load these on demand, so the login page never downloads them.
	let UnsavedChangesDialog = $state<
		typeof import('#lib/components/unsaved-changes-dialog.svelte').default | null
	>(null);
	let unsavedChangesDialogRequested = false;
	$effect(() => {
		// The dialog only asks about registered changes, so it loads with the first one.
		if (!unsavedChanges.hasChanges || unsavedChangesDialogRequested) return;
		unsavedChangesDialogRequested = true;
		void import('#lib/components/unsaved-changes-dialog.svelte')
			.then((module) => {
				UnsavedChangesDialog = module.default;
			})
			.catch((error) => {
				unsavedChangesDialogRequested = false;
				// Keep editing rather than leave a navigation waiting on a dialog that never opens.
				unsavedChanges.answer(false);
				captureClientException(error, { error_boundary: 'unsaved_changes_dialog' });
			});
	});
	let CommandPaletteHost = $state<
		typeof import('#lib/components/command-palette/command-palette-host.svelte').default | null
	>(null);
	let commandPaletteRequested = false;
	$effect(() => {
		if (!commandPaletteAvailable || commandPaletteRequested) return;
		commandPaletteRequested = true;
		void import('#lib/components/command-palette/command-palette-host.svelte')
			.then((module) => {
				CommandPaletteHost = module.default;
				if (commandPaletteAsked) module.commandPalette.open();
			})
			.catch((error) => {
				commandPaletteRequested = false;
				captureClientException(error, { error_boundary: 'command_palette' });
			});
	});
	// Until the palette's own listener is here, Ctrl+K would jump to the browser's address bar.
	let commandPaletteAsked = false;
	function askForCommandPalette(event: KeyboardEvent) {
		if (CommandPaletteHost || !commandPaletteAvailable || event.defaultPrevented || event.repeat)
			return;
		if (event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey) return;
		if (event.metaKey === event.ctrlKey) return;
		event.preventDefault();
		commandPaletteAsked = true;
	}
	let PublicHome = $state<typeof import('./_components/PublicHome.svelte').default | null>(null);
	let publicHomeFailed = $state(false);
	let publicHomeRequested = false;
	$effect(() => {
		if (!showPublicHome || publicHomeRequested) return;
		publicHomeRequested = true;
		void import('./_components/PublicHome.svelte')
			.then((module) => {
				PublicHome = module.default;
			})
			.catch((error) => {
				publicHomeFailed = true;
				captureClientException(error, { error_boundary: 'public_home' });
			});
	});

	let isPublicImageEditorRoute = $derived(
		currentPath === '/image-editor' || currentPath.startsWith('/image-editor/local_design_')
	);
	let isPublicLocalEditorRoute = $derived(
		['/video-editor', '/quick-cut', '/record'].some(
			(route) => currentPath === route || currentPath.startsWith(`${route}/`)
		)
	);
	let isPublicCheckoutTransactionRoute = $derived(
		currentPath === '/checkout' &&
			Boolean(paddleTransactionIDFromSearchParams(page.url.searchParams))
	);
	let isPublicRoute = $derived(
		currentPath === '/approve' ||
			currentPath === '/connect' ||
			currentPath === '/' ||
			currentPath === '/draft-import' ||
			isErrorRoute ||
			isPublicProfileRoute ||
			isPublicImageEditorRoute ||
			isPublicLocalEditorRoute ||
			isPublicCheckoutTransactionRoute ||
			publicRoutes.some((route) => currentPath.startsWith(route))
	);
	let needsOnboarding = $state(false);
	let onboardingChecked = $state(false);
	let onboardingCheckedPath = $state('');
	let onboardingCheckedActorID = $state('');
	let observedOnboardingActorID = $state<string | null>(null);
	let observedWorkspaceAccessKey = $state<string | null>(null);
	let onboardingCheckInFlightForPath = $state('');
	let onboardingCheckInFlightActorID = $state('');
	let onboardingCheckRequestSequence = 0;
	let ssoChallengeInFlight = $state(false);
	let ssoChallengeActorID = $state('');
	let ssoChallengeWorkspaceID = $state('');
	let ssoChallengePath = $state('');
	let ssoChallengeRequestSequence = 0;
	let isOrganizationOwnershipRoute = $derived(isOrganizationOwnershipSettingsRoute(page.url));
	// The invite page joins a workspace itself; gating it on onboarding would
	// remount it the moment the new workspace appears.
	let routeSkipsWorkspaceBootstrap = $derived(
		currentPath === '/approve' ||
			currentPath === '/connect' ||
			currentPath === '/onboarding' ||
			currentPath === '/invite' ||
			currentPath === '/draft-import' ||
			currentPath === '/checkout' ||
			currentPath === '/ownership-transfer' ||
			isOrganizationOwnershipRoute ||
			isErrorRoute
	);
	const workspaceAccessKey = $derived.by(() => {
		const workspace = workspaceCtx.currentWorkspace;
		return [
			workspaceCtx.workspaces.length,
			workspace?.id ?? '',
			workspace?.sso_required ? 'required' : 'optional',
			workspace?.sso_authenticated ? 'authenticated' : 'unauthenticated',
			workspace?.sso_identity_linked ? 'linked' : 'unlinked',
			workspace?.sso_provider_id ?? '',
			workspace?.plan_required ? 'unpaid' : 'paid'
		].join('\u0000');
	});

	function authenticatedPublicTarget() {
		const target = safeSameOriginRedirect(page.url);
		if (target === '/login' || target.startsWith('/login?') || target.startsWith('/register')) {
			return '/';
		}
		return target;
	}

	function onboardingTarget() {
		// The email code page already carries the onboarding address someone was heading to.
		const heading = safeSameOriginRedirect(page.url, '');
		if (heading === '/onboarding' || heading.startsWith('/onboarding?')) return heading;

		const billingPeriod = page.url.searchParams.get('billing_period');
		const onboardingPath = onboardingPathForPlan(page.url.searchParams.get('plan'), billingPeriod);
		const target = new URL(onboardingPath || '/onboarding', page.url.href);
		const purchaseChoice = page.url.searchParams.get('purchase_choice');
		if (purchaseChoice) target.searchParams.set('purchase_choice', purchaseChoice);

		const redirect = safeSameOriginRedirect(page.url, '');
		if (redirect) target.searchParams.set('redirect', redirect);
		if (!redirect && currentPath === '/' && page.url.searchParams.has('tool_draft')) {
			target.searchParams.set('redirect', `${currentPath}${page.url.search}`);
		}

		if (
			!redirect &&
			currentPath.startsWith('/image-editor/local_design_') &&
			page.url.searchParams.get('import') === '1'
		) {
			target.searchParams.set('redirect', `${currentPath}${page.url.search}`);
		}
		return `${target.pathname}${target.search}`;
	}

	function legalAcceptanceTarget() {
		const redirect = `${currentPath}${page.url.search}`;
		return `/legal-acceptance?redirect=${encodeURIComponent(redirect)}`;
	}

	const planRequired = $derived(isPlanRequired(workspaceCtx.currentWorkspace));
	/** Pages for an account, a link someone was sent, or local work do not wait for a plan. */
	const opensWithoutPlan = $derived(
		routeSkipsWorkspaceBootstrap ||
			isPublicImageEditorRoute ||
			currentPath === '/image-editor/new' ||
			isPublicLocalEditorRoute ||
			isAppRouteInFamily(currentPath, 'settings') ||
			publicRoutes.some((route) => currentPath.startsWith(route))
	);
	function checkoutTarget() {
		const destination = `${currentPath}${page.url.search}`;
		return destination === '/'
			? '/checkout'
			: `/checkout?redirect=${encodeURIComponent(destination)}`;
	}

	let pendingRedirect = $derived.by(() => {
		if (currentPath === '/draft-import') return null;
		if (authState.isLoading) return null;
		if (authState.initializationError) return null;

		const isOnboardingPage = currentPath === '/onboarding';
		if (!authState.isAuthenticated && !isPublicRoute && !isOnboardingPage) {
			const destination = `${currentPath}${page.url.search}${page.url.hash}`;
			return `/login?redirect=${encodeURIComponent(destination)}`;
		}

		if (!authState.isAuthenticated) return null;
		if (isPublicProfileRoute) return null;

		if (authState.user?.legal_acceptance_required) {
			return currentPath === '/legal-acceptance' ? null : legalAcceptanceTarget();
		}
		if (currentPath === '/legal-acceptance') {
			const target = safeSameOriginRedirect(page.url);

			return target === '/legal-acceptance' || target.startsWith('/legal-acceptance?')
				? '/'
				: target;
		}
		if (
			(!onboardingChecked || onboardingCheckedActorID !== (authState.user?.id ?? '')) &&
			!routeSkipsWorkspaceBootstrap
		) {
			return null;
		}

		if (needsOnboarding) {
			// A pending invitation joins a workspace, so it comes before creating one.
			const invitation = safeSameOriginRedirect(page.url, '');
			if (invitation.startsWith('/invite?') && currentPath !== '/invite') return invitation;

			if (
				(isPublicImageEditorRoute || isPublicLocalEditorRoute) &&
				!(
					currentPath.startsWith('/image-editor/local_design_') &&
					page.url.searchParams.get('import') === '1'
				)
			) {
				return null;
			}
			if (!isOnboardingPage && currentPath !== '/invite' && onboardingCheckedPath === currentPath) {
				return onboardingTarget();
			}
			return null;
		}

		if (currentPath === '/login' || currentPath === '/register') {
			return authenticatedPublicTarget();
		}
		if (planRequired && !opensWithoutPlan) return checkoutTarget();

		return confinedApproverRedirect(
			workspaceCtx.currentWorkspace,
			currentPath,
			page.url.searchParams.get('tab') || page.url.hash.replace(/^#/, '') || null
		);
	});
	let commandPaletteAvailable = $derived(
		authState.isAuthenticated &&
			Boolean(workspaceCtx.currentWorkspace) &&
			!isPreviewRoute &&
			!isErrorRoute &&
			!pendingRedirect &&
			!isConfinedApprover(workspaceCtx.currentWorkspace) &&
			!planRequired &&
			(!isStandaloneRoute || isEditorRoute(currentPath) || isWorkflowEditor)
	);
	const loadingApp = $derived(
		authState.isLoading ||
			Boolean(pendingRedirect) ||
			ssoChallengeInFlight ||
			(!isPublicProfileRoute &&
				!routeSkipsWorkspaceBootstrap &&
				authState.isAuthenticated &&
				!authState.user?.legal_acceptance_required &&
				(!onboardingChecked || onboardingCheckedActorID !== (authState.user?.id ?? '')))
	);
	// Local editors open without a server, so they never wait for one.
	const waitsForServer = $derived(
		!isPreviewRoute && !isErrorRoute && !isPublicLocalEditorRoute && !isPublicImageEditorRoute
	);
	const startFailed = $derived(Boolean(authState.initializationError));
	const blockedByConnection = $derived(
		waitsForServer && (startFailed || (loadingApp && serverConnection.status !== 'online'))
	);

	// Words typed before the app was here belong to the composer and to no other page.
	$effect(() => {
		if (authState.isLoading) return;
		if (!authState.isAuthenticated || pendingRedirect || currentPath !== '/' || isErrorRoute)
			dropStartWriting();
	});
	$effect(() => setStartWritingHidden(blockedByConnection || shellLoadFailed));

	// Paused reads keep what is on screen and continue by themselves once OpenPost answers.
	$effect(() => {
		onlineManager.setOnline(!waitsForServer || serverConnection.status === 'online');
	});
	onMount(() => serverConnection.watch());

	function startSession() {
		return auth.initialize({
			optional: isPublicRoute,
			preferredWorkspaceID: workspaceCtx.preferredWorkspaceID()
		});
	}

	async function openSession() {
		const workspaceID = workspaceCtx.preferredWorkspaceID();
		const opensWorkspacePage = !isStandaloneRoute && (currentPath === '/' || !isPublicRoute);
		if (workspaceID && opensWorkspacePage && restoreStartAnswers(workspaceID))
			unconfirmedWorkspaceID = workspaceID;
		await startSession();
		await confirmSession();
	}
	async function confirmSession() {
		const workspaceID = unconfirmedWorkspaceID;
		const actorID = authState.user?.id;
		if (!workspaceID || !actorID) return;
		const projection = auth.captureUserProjection(actorID);
		const options = appBootstrapQueryOptions(appBootstrapQueryAPI, workspaceID);
		const remembered = queryClient.getQueryData(options.queryKey);
		let bootstrap: AppBootstrap;
		try {
			bootstrap = await queryClient.fetchQuery({ ...options, staleTime: 0 });
		} catch {
			return;
		}
		if (unconfirmedWorkspaceID !== workspaceID) return;
		unconfirmedWorkspaceID = '';
		// The cache keeps the object it had when the new answer says the same.
		if (queryClient.getQueryData(options.queryKey) === remembered) return;
		if (authState.user?.id !== actorID) return;
		if (!bootstrap.authenticated) {
			// Words already written stay on the page, which asks to sign in again above them.
			if (unsavedChanges.hasChanges) auth.expireSession();
			else auth.dropRememberedSession();
		} else if (bootstrap.user?.id !== actorID) {
			await startSession();
		} else {
			await workspaceCtx.followBootstrap();
			auth.projectBootstrap(bootstrap, projection);
		}
	}
	$effect(() => {
		if (!unconfirmedWorkspaceID || serverConnection.status !== 'online') return;
		const timer = setInterval(() => void confirmSession(), 10_000);
		return () => clearInterval(timer);
	});
	function keepStartAnswers() {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		// Another tab that signed out removed the stored workspace, and these answers go with it.
		if (!workspaceID || workspaceCtx.preferredWorkspaceID() !== workspaceID) return;
		if (authState.isAuthenticated && !authState.sessionExpired) rememberStartAnswers(workspaceID);
	}

	// The first read gave up before the outage was confirmed, or OpenPost answered with an error.
	$effect(() => {
		if (!startFailed || serverConnection.status !== 'online') return;
		const timer = setTimeout(() => void startSession(), startRetryDelay);
		startRetryDelay = Math.min(startRetryDelay * 2, 15_000);
		return () => clearTimeout(timer);
	});
	let startRetryDelay = 1_000;

	async function retryConnection() {
		await serverConnection.check();
		if (startFailed && serverConnection.status === 'online') await startSession();
	}

	let showPublicHome = $derived(
		currentPath === '/' && isManagedEdition && !authState.isLoading && !authState.isAuthenticated
	);

	onMount(() => {
		if (isPreviewRoute) return;
		isManagedEdition = isHostedEdition();
		captureWebReauthGrant();
		feedbackDiagnostics.initialize();
		soundPreferences.initialize();
		void initializeAppTelemetry();
		void openSession();
		const onVisibilityChange = () => {
			if (document.visibilityState === 'hidden') keepStartAnswers();
		};
		window.addEventListener('pagehide', keepStartAnswers);
		document.addEventListener('visibilitychange', onVisibilityChange);
		return () => {
			window.removeEventListener('pagehide', keepStartAnswers);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	});

	$effect(() => {
		feedbackDiagnostics.recordNavigation(currentPath);
	});

	$effect(() => {
		void publicationQueryInvalidationBridge.observe(ui.publicationInvalidations);
	});

	$effect(() => {
		if (pendingRedirect) void goto(resolveAppPath(pendingRedirect));
	});

	async function checkOnboarding(path: string) {
		const actorID = authState.user?.id ?? '';
		if (!authState.isAuthenticated || authState.isLoading || !actorID) return;
		const requestSequence = ++onboardingCheckRequestSequence;
		onboardingCheckInFlightForPath = path;
		onboardingCheckInFlightActorID = actorID;
		const isCurrentRequest = () =>
			requestSequence === onboardingCheckRequestSequence &&
			authState.user?.id === actorID &&
			currentPath === path;
		let nextNeedsOnboarding = false;
		try {
			await workspaceCtx.initialize();
			if (!isCurrentRequest()) return;
			nextNeedsOnboarding = workspaceCtx.workspaces.length === 0;
			const workspace = workspaceCtx.currentWorkspace;
			if (workspace?.sso_required && !workspace.sso_authenticated) {
				if (!workspace.sso_identity_linked) {
					const securitySettings =
						currentPath === '/settings' && page.url.searchParams.get('tab') === 'security';

					if (!securitySettings) {
						if (!isCurrentRequest()) return;
						await goto(resolveAppPath('/settings?tab=security'));
						return;
					}
					nextNeedsOnboarding = false;
				} else {
					if (!isCurrentRequest()) return;
					await startWorkspaceSSO({
						providerID: workspace.sso_provider_id,
						actorID,
						workspaceID: workspace.id,
						path,
						returnPath: `${currentPath}${page.url.search}`
					});
					return;
				}
			}
		} catch {
			if (!isCurrentRequest()) return;
			// Without an answer, only someone this browser has never seen in a workspace is new.
			nextNeedsOnboarding = !workspaceCtx.currentWorkspace;
		} finally {
			if (
				requestSequence === onboardingCheckRequestSequence &&
				onboardingCheckInFlightForPath === path &&
				onboardingCheckInFlightActorID === actorID
			) {
				onboardingCheckInFlightForPath = '';
				onboardingCheckInFlightActorID = '';
			}
		}
		if (!isCurrentRequest()) return;
		needsOnboarding = nextNeedsOnboarding;
		onboardingChecked = true;
		onboardingCheckedPath = path;
		onboardingCheckedActorID = actorID;
	}

	async function startWorkspaceSSO({
		providerID,
		actorID,
		workspaceID,
		path,
		returnPath
	}: {
		providerID: string | undefined;
		actorID: string;
		workspaceID: string;
		path: string;
		returnPath: string;
	}) {
		if (!providerID || authState.user?.id !== actorID) return;
		if (
			ssoChallengeInFlight &&
			ssoChallengeActorID === actorID &&
			ssoChallengeWorkspaceID === workspaceID &&
			ssoChallengePath === path
		) {
			return;
		}
		const requestSequence = ++ssoChallengeRequestSequence;
		ssoChallengeInFlight = true;
		ssoChallengeActorID = actorID;
		ssoChallengeWorkspaceID = workspaceID;
		ssoChallengePath = path;
		try {
			const { data, error } = await client.POST('/auth/oidc/{provider_id}/reauth', {
				params: { path: { provider_id: providerID } },
				body: {
					action: `organization.access:${workspaceID}`,
					return_path: returnPath,
					native: false
				}
			});

			if (
				requestSequence !== ssoChallengeRequestSequence ||
				authState.user?.id !== actorID ||
				workspaceCtx.currentWorkspace?.id !== workspaceID ||
				currentPath !== path ||
				`${currentPath}${page.url.search}` !== returnPath
			) {
				return;
			}
			if (error || !data?.authorization_url) return;
			navigateTo(data.authorization_url);
		} finally {
			if (requestSequence === ssoChallengeRequestSequence) {
				ssoChallengeInFlight = false;
				ssoChallengeActorID = '';
				ssoChallengeWorkspaceID = '';
				ssoChallengePath = '';
			}
		}
	}

	// Ownership stays reachable without a usable workspace (none left, or one
	// behind SSO), so it skips the onboarding and SSO gates. The app shell still
	// shows the current workspace: load the list in the background, once per actor.
	let ownershipWorkspaceActorID = '';
	$effect(() => {
		if (!isOrganizationOwnershipRoute) return;
		const actorID = authState.user?.id ?? '';
		if (authState.isLoading || !authState.isAuthenticated || !actorID) return;
		if (ownershipWorkspaceActorID === actorID || workspaceCtx.currentWorkspace) return;
		ownershipWorkspaceActorID = actorID;
		void workspaceCtx.initialize().catch(() => undefined);
	});

	$effect(() => {
		const actorID = authState.user?.id ?? '';
		if (observedOnboardingActorID === null) observedOnboardingActorID = actorID;
		else if (observedOnboardingActorID !== actorID) {
			observedOnboardingActorID = actorID;
			needsOnboarding = false;
			onboardingChecked = false;
			onboardingCheckedPath = '';
			onboardingCheckedActorID = '';
			onboardingCheckRequestSequence += 1;
			onboardingCheckInFlightForPath = '';
			onboardingCheckInFlightActorID = '';
		}
		if (
			onboardingCheckInFlightForPath &&
			(onboardingCheckInFlightActorID !== actorID || onboardingCheckInFlightForPath !== currentPath)
		) {
			onboardingCheckRequestSequence += 1;
			onboardingCheckInFlightForPath = '';
			onboardingCheckInFlightActorID = '';
		}
		if (
			ssoChallengeInFlight &&
			(ssoChallengeActorID !== actorID ||
				ssoChallengeWorkspaceID !== (workspaceCtx.currentWorkspace?.id ?? '') ||
				ssoChallengePath !== currentPath)
		) {
			ssoChallengeRequestSequence += 1;
			ssoChallengeInFlight = false;
			ssoChallengeActorID = '';
			ssoChallengeWorkspaceID = '';
			ssoChallengePath = '';
		}
		if (isPublicProfileRoute || routeSkipsWorkspaceBootstrap) return;
		const accessKey = workspaceAccessKey;
		if (observedWorkspaceAccessKey === null) observedWorkspaceAccessKey = accessKey;
		else if (observedWorkspaceAccessKey !== accessKey) {
			observedWorkspaceAccessKey = accessKey;
			onboardingChecked = false;
			onboardingCheckedPath = '';
			onboardingCheckedActorID = '';
		}
		if (
			authState.isLoading ||
			!authState.isAuthenticated ||
			authState.user?.legal_acceptance_required
		) {
			onboardingChecked = false;
			onboardingCheckedPath = '';
			onboardingCheckedActorID = '';
			onboardingCheckRequestSequence += 1;
			onboardingCheckInFlightForPath = '';
			onboardingCheckInFlightActorID = '';
			return;
		}

		const shouldRecheckAfterOnboarding =
			needsOnboarding && currentPath !== '/onboarding' && onboardingCheckedPath !== currentPath;
		if (
			(!onboardingChecked ||
				onboardingCheckedActorID !== actorID ||
				shouldRecheckAfterOnboarding) &&
			(onboardingCheckInFlightForPath !== currentPath || onboardingCheckInFlightActorID !== actorID)
		) {
			onboardingChecked = false;
			checkOnboarding(currentPath);
		}
	});
</script>

<svelte:window onbeforeunload={warnBeforeUnload} onkeydown={askForCommandPalette} />
<!-- Only until the page sets its own title: a later write here would replace that one. -->
<svelte:head><title>{startTitle}</title></svelte:head>

{#snippet standaloneLanguageSwitcher()}
	<div class="absolute end-4 top-4 z-20">
		<LanguageSwitcher compact />
	</div>
{/snippet}

<QueryClientProvider client={queryClient}>
	<!-- One provider groups tooltip delays app-wide: after one opens, neighbours open at once. -->
	<Tooltip.Provider>
		<!-- Routes that run before a workspace exists (onboarding, invite, checkout)
	use the default theme; a loaded workspace's own theme still wins there. -->
		<ThemeAppShell
			publicDefault={isPublicRoute ||
				routeSkipsWorkspaceBootstrap ||
				isOrganizationOwnershipSettingsRoute(page.url)}
		/>
		<AppBrandingRuntime
			enabled={!isPreviewRoute &&
				!isPublicProfileRoute &&
				!publicRoutes.some((route) => currentPath.startsWith(route)) &&
				![
					'/onboarding',
					'/checkout',
					'/ownership-transfer',
					'/draft-import',
					'/legal-acceptance'
				].includes(currentPath)}
		/>
		<NavigationProgress />
		{#if !isPreviewRoute}
			<PwaManager />
		{/if}
		<ModeWatcher disableHeadScriptInjection themeColors={{ light: '#faf9f7', dark: '#251f1c' }} />
		<!-- Touch dismisses toasts with a swipe, so the close button is for fine pointers. -->
		<Toaster position="bottom-center" closeButton={finePointer.current} />
		<TelemetryConsent
			title={m.telemetry_consent_title()}
			description={analyticsCookiesDescription()}
			allowLabel={m.telemetry_consent_accept()}
			cookielessLabel={m.telemetry_consent_cookieless()}
			cookielessDescription={m.telemetry_consent_cookieless_description()}
			optionsLabel={m.common_more_options()}
			offLabel={m.common_decline()}
			privacyLabel={m.common_details()}
			privacyHref="https://openpo.st/privacy"
			closeLabel={m.common_close()}
		/>
		{#if !isPreviewRoute && !isErrorRoute && !blockedByConnection}<ConnectivityNotice />{/if}
		{#key authState.user?.id ?? 'anonymous'}
			{#if isPreviewRoute}
				{@render children()}
			{:else if blockedByConnection}
				<ConnectionWaiting onRetry={() => void retryConnection()} />
			{:else if loadingApp}
				<AppLoading label={m.common_loading()} />
			{:else if !authState.isAuthenticated}
				{#if !isPublicProfileRoute && currentPath !== '/checkout' && !(currentPath === '/' && isManagedEdition) && currentPath !== '/image-editor' && !currentPath.startsWith('/image-editor/') && !isPublicLocalEditorRoute}
					{@render standaloneLanguageSwitcher()}
				{/if}
				{#if currentPath === '/' && isManagedEdition && !publicHomeFailed}
					{#if PublicHome}<PublicHome />{:else}<AppLoading label={m.common_loading()} />{/if}
				{:else if currentPath === '/'}
					<!-- The self-hosted root is the auth card: logo, product name and both ways in. -->
					<StandaloneShell
						title={appBranding.profile.display_name}
						description={m.landing_tagline()}
						logoHref="/"
					>
						<div class="grid gap-2 sm:grid-cols-2">
							<Button href={resolve('login')} class="w-full">{m.common_sign_in()}</Button>

							<Button href={resolve('register')} variant="outline" class="w-full"
								>{m.common_create_account()}</Button
							>
						</div>
					</StandaloneShell>
				{:else}
					{@render children()}
				{/if}
			{:else if isStandaloneRoute}
				{#if isManagedEdition && ['/onboarding', '/onboarding/website', '/checkout'].includes(currentPath)}
					<FeedbackHost />
				{/if}
				{#if !isWorkflowEditor && !isPublicProfileRoute && currentPath !== '/checkout' && currentPath !== '/image-editor' && !currentPath.startsWith('/image-editor/') && !isPublicLocalEditorRoute}
					{@render standaloneLanguageSwitcher()}
				{/if}
				{@render children()}
			{:else if planRequired}
				<!-- Settings on their own: the rest of the app waits for a plan. -->
				<div class="min-h-dvh bg-background">
					<AccountBar>
						{#snippet actions()}
							<Button size="sm" class="[@media(pointer:coarse)]:h-11" href={resolve('checkout')}
								>{m.settings_choose_plan()}</Button
							>
						{/snippet}
					</AccountBar>
					<div id="main-content" class="mx-auto w-full max-w-5xl">
						{@render children()}
						{#if isManagedEdition}
							<div class="px-4 pb-4 sm:px-6"><FounderNote compact /></div>
							<FeedbackHost />
						{/if}
					</div>
				</div>
			{:else}
				{#if WorkspaceShell}
					<WorkspaceShell {children} />
				{:else if shellLoadFailed}
					<div class="flex min-h-dvh items-center justify-center px-4 py-12">
						<InlineNotice tone="error" message={m.workspace_load_failed()} class="w-full max-w-lg">
							{#snippet actions()}
								<Button variant="outline" onclick={() => window.location.reload()}
									>{m.common_refresh()}</Button
								>
							{/snippet}
						</InlineNotice>
					</div>
				{:else}
					<AppLoading label={m.common_loading()} />
				{/if}
			{/if}
		{/key}
		{#if sessionExpired && SessionExpiredDialog}<SessionExpiredDialog />{/if}
		{#if UnsavedChangesDialog}<UnsavedChangesDialog changes={unsavedChanges} />{/if}
		{#if commandPaletteAvailable && CommandPaletteHost}
			<CommandPaletteHost
				shellDialogs={!isStandaloneRoute && WorkspaceShell !== null}
				isInstanceAdmin={Boolean(authState.user?.is_admin)}
			/>
		{/if}
	</Tooltip.Provider>
</QueryClientProvider>
