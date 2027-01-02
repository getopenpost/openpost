<script lang="ts">
	import { isHostedEdition } from '#lib/edition.ts';
	import {
		type ApiProblem,
		apiProblem,
		errorStatus,
		UserFacingError,
		toUserMessage
	} from '#lib/errors.ts';
	import YouTubeBrand from './youtube-brand.svelte';
	import XMessagingSettings from '#lib/components/x-messaging-settings.svelte';
	import { onDestroy, tick } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { client, type SocialAccount, type ProviderInfo } from '#lib/api/client.ts';
	import type { AccountManagementProps } from '#lib/account-management.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Panel from '@openpost/ui/components/panel';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import SocialSetPanel from './social-set-panel.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import WorkspaceZernioSettings from '#lib/components/settings/WorkspaceZernioSettings.svelte';
	import ConnectStage from '#lib/components/connect-stage.svelte';
	import CredentialConnectDialog from '#lib/components/credential-connect-dialog.svelte';
	import OAuthConfirmDialog from '#lib/components/oauth-confirm-dialog.svelte';
	import AccountSlackDialog from './account-slack-dialog.svelte';
	import AccountConnectionLinks from './account-connection-links.svelte';
	import FediverseConnectDialog from '#lib/components/fediverse-connect-dialog.svelte';
	import TelegramConnectionDialog from '#lib/components/telegram-connection-dialog.svelte';
	import TelegramCodeDialog from '#lib/components/telegram-code-dialog.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatSocialAccountName, getPlatformName, getPlatformColor } from '#lib/utils.ts';
	import { accountCountLabel } from '#lib/calendar/account-count.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { accountConnectionHref } from '#lib/account-management-route.ts';
	import {
		accountContextLabel,
		accountDisplayName,
		accountKindLabel,
		accountPlatformName,
		accountServer,
		accountSlug,
		isConnectorProvider,
		providerHasNativeConnection,
		providerCanConnect,
		providerConnectionMethod,
		providerDescription,
		providerNeedsAdminSetup,
		providerReadiness,
		providerReadinessMessage,
		providerStatusLabel,
		providerTitle,
		splitPopularProviders
	} from './account-presentation';
	import { networkSetupGuide, openDocs } from '#lib/docs-links.ts';
	import { m } from '#lib/paraglide/messages.js';
	import AccountFeaturePresentation from '#lib/components/account-feature-presentation.svelte';
	import AccountFeatureSetupDialog from '#lib/components/account-feature-setup-dialog.svelte';
	import PostImportSettings from '#lib/components/post-import-settings.svelte';
	import AccountCopies from '#lib/copies/account-copies.svelte';
	import type { components } from '#lib/api/types.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import {
		accountRemovalKinds,
		grantDestinationCount,
		type AccountRemovalKind
	} from '#lib/account-removal.ts';
	import AccountPublishingCheck from './account-publishing-check.svelte';
	import { accountPublishingReadiness } from './account-publishing-readiness.ts';
	import {
		accountFeaturesQueryOptions,
		accountProvidersQueryOptions,
		capabilityCatalogQueryOptions,
		externalCommentSettingsQueryKeys,
		externalCommentSettingsQueryOptions,
		schedulingPublicationsQueryOptions,
		publishingReadinessQueryOptions,
		featureQueryKeys,
		OpenPostQueryError,
		openPostQueryKeys,
		publicProfileQueryKeys,
		workspaceAccountsQueryOptions,
		workspaceSocialSetsQueryOptions
	} from '@openpost/query-catalog';
	import {
		accountCatalogQueryAPI,
		invalidateAccountMutationDependencies
	} from '#lib/query/accounts.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import SectionLoading from '#lib/components/section-loading.svelte';

	type ProviderEntry = ProviderInfo;
	let {
		workspace,
		accountId = '',
		workspaces,
		links,
		loading = false,
		feedback = null,
		onFeedbackDismiss = () => undefined,
		onContinue,
		onAccountsChanged,
		connectOnly = false,
		onConnected
	}: AccountManagementProps = $props();

	type AccountRemovalAction = {
		kind: AccountRemovalKind;
		account: SocialAccount;
		workspaceID: string;
	};

	function isConnectorAccount(account: SocialAccount): boolean {
		return Boolean(account.provider_installation_id);
	}

	let selectedWorkspaceId = $derived(workspace?.id ?? '');
	let canEditWorkspace = $derived(workspace?.can_edit ?? false);
	// Connecting an account is its own capability: a client may do it without
	// being able to author content.
	let canConnectWorkspace = $derived(workspace?.can_connect ?? canEditWorkspace);
	let error = $state('');

	const accountsQuery = createQuery(
		() => workspaceAccountsQueryOptions(queryAPI, selectedWorkspaceId),
		() => queryClient
	);
	const providersQuery = createQuery(
		() => ({
			...accountProvidersQueryOptions(accountCatalogQueryAPI, selectedWorkspaceId),
			enabled: !loading
		}),
		() => queryClient
	);
	let accountsMutationError = $state('');
	const accountsDenied = $derived(isAuthorizationError(accountsQuery.error));
	const providersDenied = $derived(isAuthorizationError(providersQuery.error));
	const accounts = $derived(
		accountsDenied || accountsMutationError ? [] : (accountsQuery.data ?? [])
	);
	const accountsReady = $derived(
		accountsQuery.data !== undefined && !accountsDenied && !accountsMutationError
	);
	const accountsLoading = $derived(Boolean(selectedWorkspaceId) && accountsQuery.isPending);
	const showAccountReadiness = $derived(
		!connectOnly &&
			canEditWorkspace &&
			accounts.some(
				(account) =>
					account.is_active &&
					!isConnectorAccount(account) &&
					account.publishing_backend !== 'zernio'
			)
	);
	const publishingReadinessQuery = createQuery(
		() => ({
			...publishingReadinessQueryOptions(accountCatalogQueryAPI, selectedWorkspaceId),
			enabled: !!selectedWorkspaceId && showAccountReadiness,
			select: accountPublishingReadiness
		}),
		() => queryClient
	);
	/** What the account list says about each account. Problems come first, and only known ones. */
	function needsAttention(account: SocialAccount) {
		if (!account.is_active) return true;
		if (account.publishing_backend === 'zernio') return !account.capability_checked_at;
		return publishingReadinessQuery.data?.has(account.id) ?? false;
	}
	const listedAccounts = $derived([
		...accounts.filter(needsAttention),
		...accounts.filter((account) => !needsAttention(account))
	]);
	const accountFeaturesQuery = createQuery(
		() => ({
			...accountFeaturesQueryOptions(
				featureQueryAPI,
				selectedWorkspaceId,
				accounts.map((account) => account.id)
			),
			enabled: !connectOnly && !!selectedWorkspaceId && accounts.length > 0,
			select: (features: components['schemas']['FeatureStateResponse'][]) =>
				new Set(
					features
						.filter(
							(feature) =>
								feature.feature === 'analytics' &&
								feature.availability === 'available' &&
								!feature.effective_enabled
						)
						.map((feature) => feature.social_account_id)
				)
		}),
		() => queryClient
	);

	// Accounts that appear while the page is open are pointed out once.
	let arrivedAccountIds = $state<string[]>([]);
	let knownAccounts: { workspaceID: string; ids: Set<string> } | null = null;
	$effect(() => {
		if (!accountsReady) return;
		const ids = accounts.map((account) => account.id);
		const known = knownAccounts?.workspaceID === selectedWorkspaceId ? knownAccounts.ids : null;
		knownAccounts = { workspaceID: selectedWorkspaceId, ids: new Set(ids) };
		const arrived = known ? ids.filter((id) => !known.has(id)) : [];
		if (!arrived.length) return;
		arrivedAccountIds = arrived;
		void tick().then(() =>
			document
				.querySelector(`[data-testid="account-card-${CSS.escape(arrived[0] ?? '')}"]`)
				?.scrollIntoView({ block: 'nearest' })
		);
	});
	$effect(() => {
		if (!arrivedAccountIds.length) return;
		const timer = setTimeout(() => (arrivedAccountIds = []), 4000);
		return () => clearTimeout(timer);
	});

	// A set needs something to group, so one account has none to offer.
	const showSocialSets = $derived(!connectOnly && canEditWorkspace && accounts.length > 1);
	const socialSetsQuery = createQuery(
		() => ({
			...workspaceSocialSetsQueryOptions(queryAPI, selectedWorkspaceId),
			enabled: !!selectedWorkspaceId && showSocialSets
		}),
		() => queryClient
	);
	const socialSets = $derived(socialSetsQuery.data ?? []);
	const setAccounts = $derived(accounts.filter((account) => account.platform !== 'whatsapp'));
	let socialSetOpen = $state(false);
	let socialSetId = $state('');
	const capabilitiesQuery = createQuery(
		() => ({ ...capabilityCatalogQueryOptions(queryAPI), enabled: socialSetOpen }),
		() => queryClient
	);
	function openSocialSet(id: string) {
		socialSetId = id;
		socialSetOpen = true;
	}

	const accountsLoadError = $derived(
		accountsMutationError ||
			(accountsQuery.error ? toUserMessage(accountsQuery.error, m.accounts_load_failed()) : '')
	);
	const providerEntries = $derived(providersDenied ? [] : (providersQuery.data ?? []));
	const providersReady = $derived(providersQuery.data !== undefined && !providersDenied);
	const providersLoading = $derived(providersQuery.isPending);
	const providersLoadError = $derived(
		providersQuery.error ? toUserMessage(providersQuery.error, m.accounts_load_failed()) : ''
	);
	const reportAccountsInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.accounts
	);
	const reportAccountProvidersInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.accountProviders
	);
	$effect(() => reportAccountsInitialLoad(accountsLoading));
	$effect(() => reportAccountProvidersInitialLoad(providersLoading));

	function isAuthorizationError(cause: unknown) {
		return cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403);
	}
	let compatModalOpen = $state(false);
	let compatModalProvider = $state<'mastodon' | 'pixelfed'>('mastodon');
	let customCompatInstance = $state('');
	let customCompatLoading = $state(false);
	let compatError = $state('');
	function compatProvidersFor(provider: 'mastodon' | 'pixelfed') {
		return providerEntries.filter((entry) => entry.platform === provider);
	}
	let connectionProviderEntries = $derived.by(() => {
		const entries: typeof providerEntries = [];
		for (const provider of providerEntries) {
			if (provider.platform !== 'mastodon' && provider.platform !== 'pixelfed') {
				entries.push(provider);
				continue;
			}
			const siblings = compatProvidersFor(provider.platform);
			const preferred = siblings.find(isCustomCompatProvider) ?? siblings[0];
			if (provider === preferred) entries.push(provider);
		}
		return entries;
	});
	let fediverseModalOpen = $state(false);
	let fediverseProvider = $state<'peertube' | 'lemmy' | 'piefed'>('peertube');
	let fediverseInstance = $state('');
	let fediverseUsername = $state('');
	let fediversePassword = $state('');
	let fediverseLoading = $state(false);
	let fediverseError = $state('');
	let fediverseChannels = $state<{ id: string; display_name?: string | null }[]>([]);
	let fediverseConnectionID = $state('');
	let selectedWorkspaceName = $derived(
		workspaces?.find((workspace) => workspace.id === selectedWorkspaceId)?.name ||
			m.common_select_workspace()
	);
	let toastMessage = $state('');
	let toastActionHref = $state('');
	let toastActionLabel = $state('');
	let toastTone = $state<'neutral' | 'error'>('neutral');
	let lastFailedProvider = $state.raw<ProviderEntry | null>(null);
	let lastFailedMessage = $state('');
	let lastFailedNeedsPlan = $state(false);
	/** Who can fix the last failure when trying again cannot. Null when it may pass by itself. */
	let lastFailedSetup = $state.raw<{ platform: string; note?: string } | null>(null);
	let connectingProviderKey = $state('');

	let blueskyModalOpen = $state(false);
	let blueskyHandle = $state('');
	let blueskyAppPassword = $state('');
	let blueskyLoading = $state(false);
	let blueskyError = $state('');
	let devnullModalOpen = $state(false);
	let devnullUsername = $state('');
	let devnullPrivateKey = $state('');
	let devnullLoading = $state(false);
	let devnullError = $state('');
	let discordModalOpen = $state(false);
	let telegramModalOpen = $state(false);
	let telegramLogin = $state.raw<{
		request: ConnectionRequest;
		challenge: components['schemas']['TelegramChallenge'];
	} | null>(null);
	let discordWebhookUrl = $state('');
	let discordLoading = $state(false);
	let discordError = $state('');
	let oauthConfirmOpen = $state(false);
	let oauthConfirmProvider = $state.raw<ProviderEntry | null>(null);
	let slackRequest = $state.raw<ConnectionRequest | null>(null);
	const zernioAdminProvider = $derived(providerEntries.find((provider) => provider.zernio_manage));

	let editAccountDialogOpen = $state(false);
	let editingAccount = $state<SocialAccount | null>(null);
	let editingWorkspaceID = '';
	let editRequestSequence = 0;
	let editExternalCommentSequence = 0;
	let editAccountSlug = $state('');
	let editAccountAlias = $state('');
	let editFeatureSelections = $state<Record<string, boolean>>({});
	let editFeatures = $state<components['schemas']['FeatureStateResponse'][]>([]);
	let editFeaturesReady = $state(false);
	let editFeaturesLoading = $state(false);
	let editFeaturesError = $state('');
	let editFeaturesInitial = $state<Record<string, boolean>>({});
	let editExternalCommentSetting = $state<
		components['schemas']['ExternalCommentSettingResponse'] | null
	>(null);
	let editExternalCommentSelection = $state(false);
	let editExternalCommentTouched = $state(false);
	let editExternalCommentsLoading = $state(false);
	let editExternalCommentsLoadError = $state('');
	const unsavedChanges = getOptionalUnsavedChanges();
	const editFeaturesDirty = $derived(
		JSON.stringify(editFeatureSelections) !== JSON.stringify(editFeaturesInitial)
	);
	const editExternalCommentDirty = $derived(
		Boolean(
			editExternalCommentSetting?.supported &&
			editFeatureSelections.engagement &&
			editExternalCommentSelection !== editExternalCommentSetting.enabled
		)
	);
	const accountEditDirty = $derived(
		Boolean(
			editingAccount &&
			(editAccountSlug !== accountSlug(editingAccount) ||
				editAccountAlias !== (editingAccount.alias ?? '') ||
				editFeaturesDirty ||
				editExternalCommentDirty)
		)
	);

	$effect(() => {
		unsavedChanges?.set('social-account-settings', accountEditDirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('social-account-settings');
	});
	let editAccountLoading = $state(false);
	let editAccountError = $state('');
	let accountMetadataRefreshing = $state(false);
	let accountMetadataRefreshError = $state('');
	let accountRemovalDialogOpen = $state(false);
	let accountRemovalAction = $state.raw<AccountRemovalAction | null>(null);
	let accountRemovalRequestSequence = 0;
	let activeAccountScope = '';
	let connectionMutationSequence = 0;
	const accountSlugPattern = '[a-z0-9][a-z0-9-]{0,62}';
	type ConnectionRequest = {
		workspaceID: string;
		identity: AuthIdentityToken;
		sequence: number;
	};

	function actorIsCurrent(identity: AuthIdentityToken) {
		return auth.isIdentityCurrent(identity);
	}

	function beginConnectionRequest(): ConnectionRequest | null {
		const workspaceID = selectedWorkspaceId;
		const identity = auth.captureIdentity();
		if (!workspaceID || !identity) return null;
		connectingProviderKey = '';
		return { workspaceID, identity, sequence: ++connectionMutationSequence };
	}

	function isCurrentConnectionRequest(request: ConnectionRequest): boolean {
		return (
			request.sequence === connectionMutationSequence &&
			selectedWorkspaceId === request.workspaceID &&
			actorIsCurrent(request.identity)
		);
	}

	function clearToast() {
		toastMessage = '';
		toastActionHref = '';
		toastActionLabel = '';
		toastTone = 'neutral';
	}

	function showToast(
		message: string,
		action?: { href: string; label: string },
		tone: 'neutral' | 'error' = 'error'
	) {
		error = '';
		toastMessage = message;
		toastActionHref = action?.href ?? '';
		toastActionLabel = action?.label ?? '';
		toastTone = tone;
	}

	function connectErrorMessage(error: Error, fallback: string): string {
		const message = error.message.trim();
		if (/failed to resolve instance_url host/i.test(message)) {
			return m.accounts_mastodon_connection_start_failed();
		}
		if (
			/x auth url generation failed|oauth1 .*request token failed|callback url not approved/i.test(
				message
			)
		) {
			return m.accounts_x_connection_start_failed();
		}
		// Thrown errors here carry a translated context; their cause holds the API problem.
		return toUserMessage(error, message || fallback);
	}

	function showConnectError(
		error: Error,
		fallback: string = m.accounts_connect_failed(),
		provider: ProviderEntry | null = null
	) {
		const message = connectErrorMessage(error, fallback);
		const lower = message.toLowerCase();
		const needsBilling = lower.includes('subscription') || lower.includes('social account limit');
		// Only Organization owners and admins can open Plan & usage.
		const organizationRole = workspaceCtx.currentWorkspace?.organization_role;
		const canOpenPlan = organizationRole === 'owner' || organizationRole === 'admin';
		lastFailedProvider = provider ?? lastFailedProvider;
		clearToast();
		lastFailedSetup = null;
		lastFailedNeedsPlan = needsBilling && canOpenPlan;
		lastFailedMessage = message;
	}

	/** The server says when only the people who run it can make a network work. */
	function setupProblem(problem: components['schemas']['ErrorModel']) {
		return problem.code === 'provider_app_refused' || problem.code === 'provider_setup_required';
	}

	function unavailableMessage(platform: string) {
		return m.accounts_network_unavailable({ network: getPlatformName(platform) });
	}

	function showSetupProblem(platform: string, problem: components['schemas']['ErrorModel']) {
		clearToast();
		lastFailedProvider = null;
		lastFailedNeedsPlan = false;
		lastFailedSetup = {
			platform,
			note: !canFixServer
				? askServerOwner
					? m.accounts_network_unavailable_ask()
					: undefined
				: problem.code === 'provider_app_refused'
					? m.accounts_network_refused()
					: m.accounts_network_not_set_up()
		};
		lastFailedMessage = unavailableMessage(platform);
	}

	function clearConnectionFailure() {
		lastFailedProvider = null;
		lastFailedSetup = null;
		lastFailedMessage = '';
	}

	async function loadAccounts(options: { workspaceID?: string } = {}) {
		const workspaceID = options.workspaceID ?? selectedWorkspaceId;
		if (!workspaceID || workspaceID !== selectedWorkspaceId) return;
		accountsMutationError = '';
		await accountsQuery.refetch();
	}

	async function loadProviders() {
		const workspaceID = selectedWorkspaceId;
		const result = await providersQuery.refetch();
		if (result.isSuccess && selectedWorkspaceId === workspaceID) clearConnectionFailure();
	}

	let directProviders = $derived(
		connectionProviderEntries.filter((provider) => !providerNeedsAdminSetup(provider))
	);
	const offeredProviders = $derived(splitPopularProviders(directProviders));
	let setupRequiredProviders = $derived(connectionProviderEntries.filter(providerNeedsAdminSetup));

	let discordBotConfigured = $derived(
		providerEntries
			.find((provider) => provider.platform === 'discord')
			?.configured_connection_modes?.includes('bot') ?? false
	);
	let hasConnectionFailure = $derived(Boolean(lastFailedMessage || providersLoadError));
	const canFixServer = $derived(Boolean($auth.user?.is_admin));
	// A Hosted customer has nobody to ask: we run the server.
	const askServerOwner = !isHostedEdition();

	function hasXMessaging(account: SocialAccount) {
		return account.platform === 'x' && account.publishing_backend !== 'zernio';
	}

	function canRemoveAccount(account: SocialAccount) {
		return (
			canEditWorkspace && (account.publishing_backend !== 'zernio' || workspace?.role === 'admin')
		);
	}

	let actionsOpenFor = $state('');
	/** The same list behind "…" and a right-click. */
	function accountEntries(account: SocialAccount): ObjectMenuEntry[] {
		const open = () => openEditAccount(account);
		return [
			...(hasXMessaging(account)
				? [
						{
							kind: 'item' as const,
							id: 'messages',
							label: m.x_messaging_manage(),
							icon: 'mail' as const,
							run: open
						}
					]
				: []),
			{
				kind: 'item',
				id: 'details',
				label: m.accounts_details(),
				icon: 'settings',
				run: open
			},
			...(canRemoveAccount(account)
				? [
						{ kind: 'separator' as const, id: 'remove' },
						...accountRemovalKinds(account).map((kind) => ({
							kind: 'item' as const,
							id: `remove-${kind}`,
							label: accountRemovalActionLabel(account, kind),
							icon: 'delete' as const,
							destructive: true,
							run: () => requestAccountRemoval(account, kind)
						}))
					]
				: [])
		];
	}
	const scheduledPostsQuery = createQuery(
		() => ({
			...schedulingPublicationsQueryOptions(schedulingQueryAPI, selectedWorkspaceId, {
				status: 'scheduled',
				allPages: true
			}),
			// Read when the actions open, so the number is there before the question is.
			enabled:
				!!selectedWorkspaceId &&
				canEditWorkspace &&
				(accountRemovalDialogOpen || actionsOpenFor !== '')
		}),
		() => queryClient
	);

	/** Known scheduled posts for the one account an action removes. Shared access has its own count. */
	function scheduledPostsNote(action: AccountRemovalAction): string {
		if (action.kind === 'remove-grant' && grantDestinationCount(action.account) > 1) return '';
		const count = (scheduledPostsQuery.data ?? []).filter((publication) =>
			publication.renditions?.some((rendition) => rendition.social_account_id === action.account.id)
		).length;
		if (!count) return '';
		return count === 1
			? m.accounts_disconnect_scheduled_one()
			: m.accounts_disconnect_scheduled_other({ count });
	}

	function requestAccountRemoval(account: SocialAccount, kind: AccountRemovalKind) {
		if (!selectedWorkspaceId) return;
		accountRemovalAction = { account, kind, workspaceID: selectedWorkspaceId };
		accountRemovalDialogOpen = true;
	}

	function accountRemovalActionLabel(account: SocialAccount, kind: AccountRemovalKind): string {
		if (isConnectorAccount(account)) return m.common_remove_from_openpost();
		if (kind === 'disconnect-destination') return m.accounts_disconnect_destination();
		const count = grantDestinationCount(account);
		return count > 1
			? m.accounts_remove_shared_authorization({ count })
			: m.accounts_remove_connection();
	}

	function accountRemovalTitle(): string {
		const action = accountRemovalAction;
		if (!action) return '';
		const account = accountContextLabel(action.account, providerEntries);
		if (isConnectorAccount(action.account)) {
			return m.accounts_connector_remove_title({ account });
		}
		if (action.kind === 'disconnect-destination') {
			return m.accounts_disconnect_destination_title({ account });
		}
		const count = grantDestinationCount(action.account);
		return count > 1
			? m.accounts_remove_shared_title({ count })
			: m.accounts_remove_connection_title({ account });
	}

	function accountRemovalDescription(): string {
		const action = accountRemovalAction;
		if (!action) return '';
		const account = accountContextLabel(action.account, providerEntries);
		const count = grantDestinationCount(action.account);
		if (isConnectorAccount(action.account)) {
			return m.accounts_connector_remove_body({ account });
		}
		if (action.account.zernio_managed) return m.accounts_managed_disconnect_body();
		if (action.account.publishing_backend === 'zernio') {
			return m.accounts_zernio_disconnect_body({ account });
		}
		if (action.kind === 'disconnect-destination') {
			return m.accounts_disconnect_destination_body({ account, count });
		}
		const platform = getPlatformName(action.account.platform);
		return count > 1
			? m.accounts_remove_shared_body({ count, platform })
			: m.accounts_remove_connection_body({
					account,
					platform
				});
	}

	function accountRemovalConfirmLabel(): string {
		const action = accountRemovalAction;
		if (!action) return '';
		if (isConnectorAccount(action.account)) return m.common_remove_from_openpost();
		if (action.kind === 'disconnect-destination') return m.accounts_disconnect_destination();
		return grantDestinationCount(action.account) > 1
			? m.accounts_remove_authorization()
			: m.accounts_remove_connection();
	}

	async function confirmAccountRemoval(): Promise<DestructiveActionOutcome> {
		const action = accountRemovalAction;
		if (!action || selectedWorkspaceId !== action.workspaceID || !canRemoveAccount(action.account))
			return { ok: false };
		const identity = auth.captureIdentity();
		if (!identity) return { ok: false };
		const requestSequence = ++accountRemovalRequestSequence;
		const account = action.account;
		const workspaceID = action.workspaceID;
		const count = grantDestinationCount(account);
		const isSameActor = () => actorIsCurrent(identity);
		const isCurrentRequest = () =>
			isSameActor() &&
			requestSequence === accountRemovalRequestSequence &&
			selectedWorkspaceId === workspaceID &&
			accountRemovalAction === action;
		try {
			const result =
				action.kind === 'disconnect-destination'
					? await client.DELETE('/accounts/{account_id}', {
							params: { path: { account_id: account.id } }
						})
					: await client.DELETE('/accounts/{account_id}/grant', {
							params: { path: { account_id: account.id } }
						});
			const fallback =
				action.kind === 'disconnect-destination'
					? m.accounts_disconnect_failed()
					: m.accounts_remove_authorization_failed();
			if (result.error) throw new Error(fallback, { cause: result.error });
			if (!isSameActor()) return { ok: false };
			if (action.kind === 'disconnect-destination') {
				queryClient.setQueryData<SocialAccount[]>(
					openPostQueryKeys.accounts(workspaceID),
					(current) => current?.filter((candidate) => candidate.id !== account.id)
				);
				await invalidateAccountMutationDependencies(queryClient, workspaceID);
			} else {
				await refreshAccountsAfterMutation(workspaceID, identity, isCurrentRequest);
			}
			if (!isCurrentRequest()) return { ok: false };
			onAccountsChanged();
			if (account.publishing_backend === 'zernio') {
				return {
					ok: true,
					successMessage: m.accounts_zernio_disconnected({
						account: accountContextLabel(account, providerEntries)
					})
				};
			}
			const successMessage = isConnectorAccount(account)
				? m.accounts_connector_removed_success({
						account: accountContextLabel(account, providerEntries)
					})
				: action.kind === 'disconnect-destination'
					? m.accounts_destination_disconnected_success({
							account: accountContextLabel(account, providerEntries)
						})
					: count > 1
						? m.accounts_authorization_removed_success({ count })
						: m.accounts_connection_removed_success({
								account: accountContextLabel(account, providerEntries)
							});
			return { ok: true, successMessage };
		} catch (e) {
			if (!isCurrentRequest()) return { ok: false };
			return {
				ok: false,
				message: toUserMessage(
					e,
					action.kind === 'disconnect-destination'
						? m.accounts_disconnect_failed()
						: m.accounts_remove_authorization_failed()
				)
			};
		}
	}

	async function refreshAccountsAfterMutation(
		workspaceID: string,
		identity: AuthIdentityToken,
		shouldPresent: () => boolean = () => selectedWorkspaceId === workspaceID
	) {
		if (!actorIsCurrent(identity)) return;
		const queryKey = openPostQueryKeys.accounts(workspaceID);
		await invalidateAccountMutationDependencies(queryClient, workspaceID);
		if (!actorIsCurrent(identity)) return;
		try {
			await queryClient.fetchQuery(workspaceAccountsQueryOptions(queryAPI, workspaceID));
			if (actorIsCurrent(identity) && shouldPresent() && selectedWorkspaceId === workspaceID) {
				accountsMutationError = '';
			}
		} catch (cause) {
			if (!actorIsCurrent(identity)) return;
			queryClient.removeQueries({ queryKey, exact: true });
			if (shouldPresent() && selectedWorkspaceId === workspaceID) {
				accountsMutationError = toUserMessage(cause, m.accounts_load_failed());
			}
		}
	}

	let openedDeepLink = '';
	$effect(() => {
		const scope = `${selectedWorkspaceId}:${accountId}`;
		if (!accountId || openedDeepLink === scope || !accountsReady) return;
		const account = accounts.find((item) => item.id === accountId);
		if (!account) return;
		openedDeepLink = scope;
		void openEditAccount(account);
	});

	async function openEditAccount(account: SocialAccount) {
		const workspaceID = selectedWorkspaceId;
		if (!workspaceID) return;
		const requestSequence = ++editRequestSequence;
		const externalSequence = ++editExternalCommentSequence;
		editingAccount = account;
		editingWorkspaceID = workspaceID;
		editAccountSlug = account.slug ?? '';
		editAccountAlias = account.alias ?? '';
		editAccountError = '';
		accountMetadataRefreshError = '';
		editFeatures = [];
		editFeaturesReady = false;
		editFeatureSelections = {};
		editFeaturesInitial = {};
		editFeaturesError = '';
		editExternalCommentSetting = null;
		editExternalCommentSelection = false;
		editExternalCommentTouched = false;
		editExternalCommentsLoading = false;
		editExternalCommentsLoadError = '';
		editAccountDialogOpen = true;
		await loadEditFeatures(account, workspaceID, requestSequence, externalSequence);
	}

	function applyEditFeatures(features: components['schemas']['FeatureStateResponse'][]) {
		editFeatures = features;
		const offered = features.filter((feature) => feature.availability !== 'unsupported');
		const next: Record<string, boolean> = {};
		for (const feature of offered) {
			next[feature.feature] = feature.stored_exists
				? feature.stored_enabled
				: feature.effective_enabled;
		}
		editFeatureSelections = { ...next };
		editFeaturesInitial = { ...next };
	}

	async function loadEditExternalComments(
		account: SocialAccount,
		workspaceID: string,
		externalSequence: number,
		refresh = false
	) {
		const externalOptions = externalCommentSettingsQueryOptions(featureQueryAPI, workspaceID, [
			account.id
		]);
		const isCurrentExternalLoad = () =>
			externalSequence === editExternalCommentSequence &&
			selectedWorkspaceId === workspaceID &&
			editingWorkspaceID === workspaceID &&
			editingAccount?.id === account.id;
		editExternalCommentsLoading = true;
		editExternalCommentsLoadError = '';
		try {
			if (refresh) {
				await queryClient.invalidateQueries({
					queryKey: externalOptions.queryKey,
					exact: true
				});
			}
			const externalSettings = await queryClient.fetchQuery(externalOptions);
			if (!isCurrentExternalLoad()) return;
			const setting =
				externalSettings.find((item) => item.social_account_id === account.id) ?? null;
			editExternalCommentSetting = setting;
			if (!editExternalCommentTouched) {
				editExternalCommentSelection = Boolean(setting?.enabled);
			}
		} catch (e) {
			if (!isCurrentExternalLoad()) return;
			if (e instanceof OpenPostQueryError && (e.status === 401 || e.status === 403)) {
				queryClient.removeQueries({ queryKey: externalOptions.queryKey, exact: true });
				editExternalCommentSetting = null;
				if (!editExternalCommentTouched) editExternalCommentSelection = false;
			}
			editExternalCommentsLoadError = toUserMessage(
				e,
				m.account_setup_feature_external_comments_load_failed()
			);
		} finally {
			if (externalSequence === editExternalCommentSequence) editExternalCommentsLoading = false;
		}
	}

	async function loadEditFeatures(
		account: SocialAccount,
		workspaceID: string,
		requestSequence: number,
		externalSequence: number,
		refresh = false
	) {
		const options = accountFeaturesQueryOptions(featureQueryAPI, workspaceID, [account.id]);
		const externalOptions = externalCommentSettingsQueryOptions(featureQueryAPI, workspaceID, [
			account.id
		]);
		const cachedFeatures = queryClient.getQueryData<
			components['schemas']['FeatureStateResponse'][]
		>(options.queryKey);
		const cachedExternal = queryClient.getQueryData<
			components['schemas']['ExternalCommentSettingResponse'][]
		>(externalOptions.queryKey);
		editFeaturesReady = cachedFeatures !== undefined;
		if (cachedFeatures !== undefined && !editFeaturesDirty) applyEditFeatures(cachedFeatures);
		if (cachedExternal !== undefined) {
			const setting = cachedExternal.find((item) => item.social_account_id === account.id) ?? null;
			editExternalCommentSetting = setting;
			if (!editExternalCommentTouched) {
				editExternalCommentSelection = Boolean(setting?.enabled);
			}
		}
		editFeaturesLoading = !editFeaturesReady;
		editFeaturesError = '';

		const loadFeaturesTask = (async () => {
			try {
				if (refresh) {
					await queryClient.invalidateQueries({
						queryKey: options.queryKey,
						exact: true
					});
				}
				const features = await queryClient.fetchQuery(options);
				if (
					requestSequence !== editRequestSequence ||
					selectedWorkspaceId !== workspaceID ||
					editingWorkspaceID !== workspaceID ||
					editingAccount?.id !== account.id
				) {
					return;
				}
				if (!editFeaturesReady || !editFeaturesDirty) applyEditFeatures(features);
				editFeaturesReady = true;
			} catch (e) {
				if (
					requestSequence !== editRequestSequence ||
					selectedWorkspaceId !== workspaceID ||
					editingAccount?.id !== account.id
				)
					return;
				if (e instanceof OpenPostQueryError && (e.status === 401 || e.status === 403)) {
					queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
					queryClient.removeQueries({ queryKey: externalOptions.queryKey, exact: true });
					editFeatures = [];
					editFeaturesReady = false;
					editFeatureSelections = {};
					editFeaturesInitial = {};
					editExternalCommentSetting = null;
					editExternalCommentSelection = false;
					editExternalCommentTouched = false;
				}
				editFeaturesError = toUserMessage(e, m.account_setup_error_load_failed());
			} finally {
				if (requestSequence === editRequestSequence) editFeaturesLoading = false;
			}
		})();

		const loadExternalTask = loadEditExternalComments(
			account,
			workspaceID,
			externalSequence,
			refresh
		);

		await Promise.all([loadFeaturesTask, loadExternalTask]);
	}

	function handleEditExternalCommentToggle(next: boolean) {
		if (!canEditWorkspace || editAccountLoading || !editExternalCommentSetting?.supported) return;
		editExternalCommentSequence += 1;
		editExternalCommentTouched = true;
		editExternalCommentSelection = next;
	}

	function retryEditFeatures() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		if (!account || !workspaceID) return;
		const requestSequence = ++editRequestSequence;
		const externalSequence = ++editExternalCommentSequence;
		void loadEditFeatures(account, workspaceID, requestSequence, externalSequence, true);
	}

	function retryEditExternalComments() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		if (!account || !workspaceID) return;
		const externalSequence = ++editExternalCommentSequence;
		void loadEditExternalComments(account, workspaceID, externalSequence, true);
	}

	function resetAccountEditor() {
		editRequestSequence += 1;
		editExternalCommentSequence += 1;
		editAccountDialogOpen = false;
		editingAccount = null;
		editingWorkspaceID = '';
		editFeatures = [];
		editFeaturesReady = false;
		editFeatureSelections = {};
		editFeaturesInitial = {};
		editFeaturesLoading = false;
		editExternalCommentSetting = null;
		editExternalCommentSelection = false;
		editExternalCommentTouched = false;
		editExternalCommentsLoading = false;
		editExternalCommentsLoadError = '';
		editAccountLoading = false;
		accountMetadataRefreshing = false;
	}

	async function handleEditAccountDialogOpen(nextOpen: boolean) {
		if (!nextOpen && accountEditDirty && unsavedChanges && !(await unsavedChanges.confirmDiscard()))
			return;
		if (nextOpen) editAccountDialogOpen = true;
		else resetAccountEditor();
	}

	async function reconnectAccount(account: SocialAccount, provider: ProviderEntry) {
		if (editAccountDialogOpen) {
			const workspaceID = selectedWorkspaceId;
			await handleEditAccountDialogOpen(false);
			if (editAccountDialogOpen || workspaceID !== selectedWorkspaceId) return;
		}
		if (account.platform === 'bluesky') connectBluesky(account.account_username.replace(/^@/, ''));
		else connectProvider(provider);
	}

	async function updateAccountSlug() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		const requestSequence = editRequestSequence;
		const identity = auth.captureIdentity();
		if (!account || !workspaceID || !identity || accountMetadataRefreshing) return;
		const slug = editAccountSlug.trim();
		const alias = editAccountAlias.trim();
		const featureChoices = editFeatures
			.filter((feature) => feature.availability !== 'unsupported')
			.map((feature) => ({
				account_id: account.id,
				feature: feature.feature,
				enabled: Boolean(editFeatureSelections[feature.feature]),
				source: 'user_save' as const
			}));
		const shouldSaveExternalComments = Boolean(
			canEditWorkspace &&
			editExternalCommentSetting?.supported &&
			editFeatureSelections.engagement &&
			editExternalCommentSelection !== editExternalCommentSetting.enabled
		);
		const desiredExternalComments = editExternalCommentSelection;
		const isCurrentEditor = () =>
			requestSequence === editRequestSequence &&
			actorIsCurrent(identity) &&
			selectedWorkspaceId === workspaceID &&
			editingWorkspaceID === workspaceID &&
			editingAccount?.id === account.id;
		editAccountLoading = true;
		editAccountError = '';
		clearToast();
		try {
			const { error: err } = await client.PATCH('/accounts/{account_id}', {
				params: { path: { account_id: account.id } },
				body: {
					slug,
					alias
				}
			});
			if (err) throw new Error(m.accounts_update_slug_failed(), { cause: err });
			if (!actorIsCurrent(identity)) return;
			if (isCurrentEditor() && editingAccount) {
				editingAccount = { ...editingAccount, slug, alias };
			}
			await queryClient.invalidateQueries({
				queryKey: openPostQueryKeys.accounts(workspaceID),
				exact: true
			});
			if (!actorIsCurrent(identity)) return;
			if (featureChoices.length > 0) {
				const { error: featErr } = await client.POST('/account-features', {
					body: { workspace_id: workspaceID, choices: featureChoices }
				});
				if (featErr) throw new Error(m.account_setup_error_load_failed(), { cause: featErr });
				if (!actorIsCurrent(identity)) return;
				if (isCurrentEditor()) {
					editFeaturesInitial = { ...editFeatureSelections };
				}
				await queryClient.invalidateQueries({ queryKey: featureQueryKeys.all(workspaceID) });
				await queryClient.invalidateQueries({
					queryKey: externalCommentSettingsQueryKeys.all(workspaceID)
				});
				await queryClient.invalidateQueries({
					queryKey: openPostQueryKeys.accounts(workspaceID),
					exact: true
				});
			}
			if (shouldSaveExternalComments) {
				editExternalCommentSequence += 1;
				try {
					const putResult = await client.PUT('/accounts/{account_id}/external-comments', {
						params: { path: { account_id: account.id } },
						body: { enabled: desiredExternalComments }
					});
					if (putResult.error || !putResult.data?.setting) throw apiProblem(putResult);
					const updated = putResult.data.setting;
					if (!actorIsCurrent(identity)) return;
					await queryClient.invalidateQueries({
						queryKey: externalCommentSettingsQueryKeys.all(workspaceID)
					});
					queryClient.setQueryData(
						externalCommentSettingsQueryKeys.accountSettings(workspaceID, [account.id]),
						[updated]
					);
					if (isCurrentEditor()) {
						editExternalCommentSetting = updated;
						editExternalCommentSelection = Boolean(updated.enabled);
						editExternalCommentTouched = false;
					}
				} catch (cause) {
					if (!isCurrentEditor()) return;
					showToast(
						toUserMessage(cause, m.account_setup_feature_external_comments_save_failed()),
						undefined,
						'error'
					);
					await loadAccounts({ workspaceID });
					return;
				}
			}
			if (!isCurrentEditor()) return;
			resetAccountEditor();
			await loadAccounts({ workspaceID });
		} catch (e) {
			if (!isCurrentEditor()) return;
			editAccountError = toUserMessage(e, m.accounts_update_slug_failed());
		} finally {
			if (requestSequence === editRequestSequence) editAccountLoading = false;
		}
	}

	onDestroy(() => {
		editRequestSequence += 1;
		editExternalCommentSequence += 1;
		connectionMutationSequence += 1;
		accountRemovalRequestSequence += 1;
	});

	async function refreshAccountMetadata() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		const requestSequence = editRequestSequence;
		const identity = auth.captureIdentity();
		if (!account || !workspaceID || !identity || accountMetadataRefreshing || editAccountLoading)
			return;
		const isCurrentEditor = () =>
			requestSequence === editRequestSequence &&
			actorIsCurrent(identity) &&
			selectedWorkspaceId === workspaceID &&
			editingWorkspaceID === workspaceID &&
			editingAccount?.id === account.id;
		accountMetadataRefreshing = true;
		accountMetadataRefreshError = '';
		let failureMessage: string = m.accounts_refresh_profile_failed();
		try {
			const {
				data,
				error: requestError,
				response
			} = await client.POST('/accounts/{account_id}/refresh-metadata', {
				params: { path: { account_id: account.id } }
			});
			if (requestError) {
				failureMessage = accountMetadataRefreshErrorMessage(
					apiProblem({ error: requestError, response })
				);
				throw requestError;
			}
			if (!data) throw new UserFacingError(m.accounts_refresh_profile_failed());
			if (!actorIsCurrent(identity)) return;
			queryClient.removeQueries({ queryKey: publicProfileQueryKeys.all() });
			void queryClient.invalidateQueries({
				queryKey: openPostQueryKeys.socialSets(workspaceID),
				exact: true
			});
			queryClient.setQueryData<SocialAccount[]>(
				openPostQueryKeys.accounts(workspaceID),
				(current) =>
					current?.map((candidate) =>
						candidate.id === account.id ? { ...candidate, ...data } : candidate
					)
			);
			if (!isCurrentEditor()) return;
			const refreshed = { ...account, ...data };
			if (editingAccount?.id === account.id) editingAccount = refreshed;
			onAccountsChanged();
			showToast(
				m.accounts_profile_refreshed({
					account: accountContextLabel(refreshed, providerEntries)
				}),
				undefined,
				'neutral'
			);
		} catch {
			if (isCurrentEditor()) accountMetadataRefreshError = failureMessage;
		} finally {
			if (requestSequence === editRequestSequence) accountMetadataRefreshing = false;
		}
	}

	function accountMetadataRefreshErrorMessage(problem: ApiProblem): string {
		switch (problem.status) {
			case 403:
				return m.accounts_refresh_profile_forbidden();
			case 409:
				return m.accounts_refresh_profile_conflict();
			case 501:
				return m.accounts_refresh_profile_unavailable();
			case 424:
			case 429:
				return toUserMessage(problem, m.accounts_refresh_profile_failed());
			default:
				return m.accounts_refresh_profile_failed();
		}
	}

	$effect(() => {
		const workspaceID = selectedWorkspaceId;
		if (workspaceID !== activeAccountScope) {
			activeAccountScope = workspaceID;
			accountsMutationError = '';
			connectionMutationSequence += 1;
			accountRemovalRequestSequence += 1;
			accountRemovalDialogOpen = false;
			accountRemovalAction = null;
			oauthConfirmOpen = false;
			slackRequest = null;
			blueskyModalOpen = false;
			blueskyLoading = false;
			blueskyError = '';
			discordModalOpen = false;
			telegramModalOpen = false;
			telegramLogin = null;
			discordLoading = false;
			discordError = '';
			compatModalOpen = false;
			customCompatLoading = false;
			compatError = '';
			fediverseModalOpen = false;
			fediverseLoading = false;
			fediverseError = '';
			fediverseChannels = [];
			fediverseConnectionID = '';
			connectingProviderKey = '';
		}
		if (editingWorkspaceID && editingWorkspaceID !== workspaceID) resetAccountEditor();
	});

	async function connectTwitter() {
		const request = beginConnectionRequest();
		if (!request) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		try {
			const { data, error: err } = await client.GET('/accounts/{platform}/auth-url', {
				params: {
					path: { platform: 'x' },
					query: {
						workspace_id: request.workspaceID
					}
				}
			});
			if (!isCurrentConnectionRequest(request)) return;
			if (err && setupProblem(err)) return showSetupProblem('x', err);
			if (err) throw new Error(m.accounts_x_connection_start_failed(), { cause: err });
			if (!data?.url) throw new UserFacingError(m.accounts_x_connection_start_failed());
			clearConnectionFailure();
			onContinue({
				kind: 'external-oauth',
				url: data.url,
				workspaceID: request.workspaceID
			});
		} catch (e) {
			if (!isCurrentConnectionRequest(request)) return;
			const provider = providerEntries.find((entry) => entry.platform === 'x') ?? null;
			showConnectError(
				e instanceof Error ? e : new Error(m.accounts_connect_failed()),
				undefined,
				provider
			);
		}
	}

	type CompatConnectionOptions = {
		serverName?: string;
		instanceURL?: string;
	};

	async function connectCompat(
		provider: 'mastodon' | 'pixelfed',
		options: CompatConnectionOptions
	) {
		const request = beginConnectionRequest();
		if (!request) {
			throw new UserFacingError(m.accounts_create_workspace_first());
		}

		const { data, error: err } = await client.GET('/accounts/{platform}/auth-url', {
			params: {
				path: { platform: provider },
				query: {
					workspace_id: request.workspaceID,
					server_name: options.serverName,
					instance_url: options.instanceURL
				}
			}
		});
		if (!isCurrentConnectionRequest(request)) return;
		if (err && setupProblem(err)) throw new UserFacingError(unavailableMessage(provider));
		if (err) throw new Error(m.accounts_connect_failed(), { cause: err });
		if (!data?.url) throw new UserFacingError(m.accounts_connect_failed());
		onContinue({
			kind: 'external-oauth',
			url: data.url,
			workspaceID: request.workspaceID,
			fediverse: { provider, ...options }
		});
	}

	async function connectCustomCompat() {
		const options = compatConnectionOptions();
		if (!options) return;
		customCompatLoading = true;
		compatError = '';
		try {
			await connectCompat(compatModalProvider, options);
		} catch (e) {
			compatError = connectErrorMessage(
				e instanceof Error ? e : new Error(m.accounts_connect_failed()),
				m.accounts_connect_failed()
			);
		} finally {
			customCompatLoading = false;
		}
	}

	function openFediverseModal(provider: 'peertube' | 'lemmy' | 'piefed') {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		fediverseProvider = provider;
		fediverseInstance = '';
		fediverseUsername = '';
		fediversePassword = '';
		fediverseError = '';
		fediverseChannels = [];
		fediverseConnectionID = '';
		fediverseModalOpen = true;
	}

	/** Accounts just connected here, until someone chooses what they sync. */
	let featureSetup = $state.raw<{ workspaceId: string; accountIds: string[] } | null>(null);

	async function finishConnection(
		request: ConnectionRequest,
		data: components['schemas']['AccountConnectionResponse'] | undefined,
		close: () => void
	) {
		const current = () => isCurrentConnectionRequest(request);
		await refreshAccountsAfterMutation(request.workspaceID, request.identity, current);
		if (!current()) return;
		close();
		onAccountsChanged();
		const accountIds = data?.account_ids ?? [];
		if (data?.open_fresh_composer && !onConnected) {
			// The composer asks what to sync.
			await goto(resolveAppPath(accountConnectionHref(data)));
		} else if (accountIds.length > 0 && canEditWorkspace) {
			featureSetup = { workspaceId: request.workspaceID, accountIds };
		} else onConnected?.(accountIds);
	}

	async function submitFediverseLogin() {
		if (!fediverseInstance.trim() || !fediverseUsername.trim() || !fediversePassword.trim()) {
			fediverseError = m.accounts_fediverse_fields_required();
			return;
		}
		const request = beginConnectionRequest();
		if (!request) return;
		const workspaceID = request.workspaceID;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		fediverseLoading = true;
		fediverseError = '';
		try {
			const loginBody = {
				workspace_id: workspaceID,
				instance_url: fediverseInstance.trim(),
				username: fediverseUsername.trim(),
				password: fediversePassword
			};
			const loginResult =
				fediverseProvider === 'peertube'
					? await client.POST('/accounts/peertube/login', { body: loginBody })
					: fediverseProvider === 'lemmy'
						? await client.POST('/accounts/lemmy/login', { body: loginBody })
						: await client.POST('/accounts/piefed/login', { body: loginBody });
			const { data, error: err } = loginResult;
			if (err) throw new Error(m.accounts_login_failed(), { cause: err });
			if (!isCurrentRequest()) return;
			if (data?.selection_required && data?.connection_id) {
				fediverseChannels = (data.options ?? []).map((option) => ({
					id: option.id,
					display_name: option.display_name ?? option.username ?? option.id
				}));
				fediverseConnectionID = data.connection_id;
				return;
			}
			await finishConnection(request, data, () => {
				fediverseModalOpen = false;
			});
		} catch (e) {
			if (!isCurrentRequest()) return;
			fediverseError = toUserMessage(e, m.accounts_login_failed());
		} finally {
			if (isCurrentRequest()) fediverseLoading = false;
		}
	}

	async function submitFediverseChannel(channelID: string) {
		if (!fediverseConnectionID) {
			fediverseError = m.accounts_fediverse_channel_required();
			return;
		}
		const request = beginConnectionRequest();
		if (!request) return;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		fediverseLoading = true;
		fediverseError = '';
		try {
			const { data, error: err } = await client.POST(
				'/accounts/selections/{connection_id}/complete',
				{
					params: { path: { connection_id: fediverseConnectionID } },
					body: { selection_id: channelID }
				}
			);
			if (err) throw new Error(m.accounts_login_failed(), { cause: err });
			await finishConnection(request, data, () => {
				fediverseModalOpen = false;
			});
		} catch (e) {
			if (!isCurrentRequest()) return;
			fediverseError = toUserMessage(e, m.accounts_login_failed());
		} finally {
			if (isCurrentRequest()) fediverseLoading = false;
		}
	}

	function connectBluesky(handle = '') {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		blueskyHandle = handle;
		blueskyAppPassword = '';
		blueskyError = '';
		blueskyModalOpen = true;
	}

	function connectDevNull() {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		devnullUsername = '';
		devnullPrivateKey = '';
		devnullError = '';
		devnullModalOpen = true;
	}

	async function submitBlueskyLogin() {
		if (!blueskyHandle.trim() || !blueskyAppPassword.trim()) {
			blueskyError = m.accounts_bluesky_fields_required();
			return;
		}

		const request = beginConnectionRequest();
		if (!request) return;
		const workspaceID = request.workspaceID;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		blueskyLoading = true;
		blueskyError = '';

		try {
			const { data, error: err } = await client.POST('/accounts/bluesky/login', {
				body: {
					workspace_id: workspaceID,
					handle: blueskyHandle.trim(),
					app_password: blueskyAppPassword.trim()
				}
			});
			if (err) throw new Error(m.accounts_login_failed(), { cause: err });
			await finishConnection(request, data, () => {
				blueskyModalOpen = false;
			});
		} catch (e) {
			if (!isCurrentRequest()) return;
			blueskyError = toUserMessage(e, m.accounts_login_failed());
		} finally {
			if (isCurrentRequest()) blueskyLoading = false;
		}
	}

	async function submitDevNullLogin() {
		if (!devnullUsername.trim() || !devnullPrivateKey.trim()) {
			devnullError = m.accounts_devnull_fields_required();
			return;
		}

		const request = beginConnectionRequest();
		if (!request) return;
		const workspaceID = request.workspaceID;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		devnullLoading = true;
		devnullError = '';

		try {
			const { data, error: err } = await client.POST('/accounts/devnull/login', {
				body: {
					workspace_id: workspaceID,
					username: devnullUsername.trim(),
					private_key: devnullPrivateKey.trim()
				}
			});
			if (err) throw new Error(m.accounts_login_failed(), { cause: err });
			await finishConnection(request, data, () => {
				devnullModalOpen = false;
				devnullPrivateKey = '';
			});
		} catch (e) {
			if (!isCurrentRequest()) return;
			devnullError = toUserMessage(e, m.accounts_login_failed());
		} finally {
			if (isCurrentRequest()) devnullLoading = false;
		}
	}

	function connectDiscord() {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		discordWebhookUrl = '';
		discordError = '';
		discordModalOpen = true;
	}

	async function connectDiscordBot() {
		discordModalOpen = false;
		await connectOAuthProvider('discord');
	}

	async function submitDiscordWebhook() {
		if (!discordWebhookUrl.trim()) {
			discordError = m.accounts_discord_url_required();
			return;
		}
		const request = beginConnectionRequest();
		if (!request) return;
		const workspaceID = request.workspaceID;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		discordLoading = true;
		discordError = '';
		try {
			const { data, error: err } = await client.POST('/accounts/discord/webhook', {
				body: {
					workspace_id: workspaceID,
					webhook_url: discordWebhookUrl.trim()
				}
			});
			if (err) throw new Error(m.accounts_connect_failed(), { cause: err });
			await finishConnection(request, data, () => {
				discordModalOpen = false;
			});
		} catch (requestError) {
			if (!isCurrentRequest()) return;
			discordError = connectErrorMessage(
				requestError instanceof Error
					? requestError
					: new Error(m.accounts_discord_verify_failed()),
				m.accounts_discord_verify_failed()
			);
		} finally {
			if (isCurrentRequest()) discordLoading = false;
		}
	}

	async function connectOAuthProvider(
		platform: string,
		connectionMode?: 'oauth' | 'instagram_login'
	) {
		const request = beginConnectionRequest();
		if (!request) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		try {
			const { data, error: err } = await client.GET('/accounts/{platform}/auth-url', {
				params: {
					path: { platform },
					query: {
						workspace_id: request.workspaceID,
						connection_mode: connectionMode
					}
				}
			});
			if (!isCurrentConnectionRequest(request)) return;
			if (err && setupProblem(err)) return showSetupProblem(platform, err);
			if (err) throw new Error(m.accounts_connect_failed(), { cause: err });
			if (!data?.url) throw new UserFacingError(m.accounts_connect_failed());
			clearConnectionFailure();
			onContinue({
				kind: 'external-oauth',
				url: data.url,
				workspaceID: request.workspaceID
			});
		} catch (e) {
			if (!isCurrentConnectionRequest(request)) return;
			const provider = providerEntries.find((entry) => entry.platform === platform) ?? null;
			showConnectError(
				e instanceof Error ? e : new Error(m.accounts_connect_failed()),
				undefined,
				provider
			);
		}
	}

	function providerKey(provider: ProviderEntry): string {
		return provider.installation_id || provider.platform;
	}

	function providerTestID(provider: ProviderEntry): string {
		return provider.installation_id || provider.platform;
	}

	// Networks that need this server's setup are listed apart, so a tile connects or checks again.
	function providerActionEnabled(provider: ProviderEntry): boolean {
		return (
			connectingProviderKey !== providerKey(provider) &&
			(providerCanConnect(provider) || providerReadiness(provider).action === 'retry')
		);
	}

	function providerActionLabel(provider: ProviderEntry): string {
		if (connectingProviderKey && connectingProviderKey === providerKey(provider)) {
			return m.common_connecting();
		}
		if (providerCanConnect(provider)) return m.common_connect();
		const { action } = providerReadiness(provider);
		if (action === 'retry') return m.accounts_provider_retry_readiness();
		if (action === 'reconnect') return m.common_reconnect_account();
		return m.accounts_provider_unavailable();
	}

	function handleProviderAction(provider: ProviderEntry) {
		if (providerCanConnect(provider)) {
			connectProvider(provider);
			return;
		}
		if (providerReadiness(provider).action !== 'retry') return;
		clearConnectionFailure();
		void loadProviders();
	}

	function isCustomCompatProvider(provider: ProviderEntry): boolean {
		return (
			(provider.platform === 'mastodon' || provider.platform === 'pixelfed') &&
			providerCanConnect(provider) &&
			!provider.instance_url
		);
	}

	function compatHost(value: string): string {
		try {
			const url = new URL(value.includes('://') ? value : `https://${value}`);
			return url.host.toLowerCase();
		} catch {
			return '';
		}
	}

	function compatConnectionOptions(): CompatConnectionOptions | null {
		const instance = customCompatInstance.trim();
		if (!instance) {
			compatError =
				compatModalProvider === 'pixelfed'
					? m.accounts_enter_pixelfed_instance()
					: m.accounts_enter_mastodon_instance();
			return null;
		}

		const instanceHost = compatHost(instance);
		const configuredProvider = compatProvidersFor(compatModalProvider).find(
			(provider) =>
				(provider.instance_url && compatHost(provider.instance_url) === instanceHost) ||
				provider.name?.toLowerCase() === instance.toLowerCase()
		);
		if (configuredProvider) {
			return {
				serverName: configuredProvider.name || configuredProvider.instance_url
			};
		}

		if (compatProvidersFor(compatModalProvider).some(isCustomCompatProvider)) {
			return { instanceURL: instance };
		}

		compatError =
			compatModalProvider === 'pixelfed'
				? m.accounts_pixelfed_instance_unavailable()
				: m.accounts_mastodon_instance_unavailable();
		return null;
	}

	function openCompatModal(provider: 'mastodon' | 'pixelfed') {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		compatModalProvider = provider;
		customCompatInstance = '';
		compatError = '';
		compatModalOpen = true;
	}

	async function openCompatCode() {
		const options = compatConnectionOptions();
		if (!options) return;
		const request = beginConnectionRequest();
		if (!request) {
			compatError = m.accounts_create_workspace_first();
			return;
		}

		const query = {
			workspace_id: request.workspaceID,
			server_name: options.serverName,
			instance_url: options.instanceURL
		};

		try {
			const { error: err } = await client.GET('/accounts/{platform}/auth-url', {
				params: { path: { platform: compatModalProvider }, query }
			});
			if (!isCurrentConnectionRequest(request)) return;
			if (err && setupProblem(err)) {
				throw new UserFacingError(unavailableMessage(compatModalProvider));
			}
			if (err) {
				throw new Error(
					compatModalProvider === 'pixelfed'
						? m.accounts_pixelfed_connection_start_failed()
						: m.accounts_mastodon_connection_start_failed(),
					{ cause: err }
				);
			}
			onContinue({
				kind: 'fediverse-code',
				href:
					compatModalProvider === 'pixelfed'
						? links.pixelfedCallbackHref
						: links.mastodonCallbackHref,
				workspaceID: request.workspaceID,
				fediverse: { provider: compatModalProvider, ...options }
			});
		} catch (e) {
			if (!isCurrentConnectionRequest(request)) return;
			compatError = connectErrorMessage(
				e instanceof Error ? e : new Error(m.accounts_connect_failed()),
				m.accounts_connect_failed()
			);
		}
	}

	function usesRedirectOAuth(provider: ProviderEntry): boolean {
		return provider.auth_mode === 'oauth';
	}

	function connectProvider(provider: ProviderEntry) {
		if (!providerCanConnect(provider) || connectingProviderKey === providerKey(provider)) return;
		clearConnectionFailure();
		if (provider.zernio_managed && provider.platform !== 'instagram') {
			void connectZernio(provider);
			return;
		}
		// Ask only when there is a choice or something to know first. The network shows its own
		// consent page next, so a dialog with a single Continue button would only repeat it.
		if (
			!isConnectorProvider(provider) &&
			(provider.zernio_available || ['instagram', 'snapchat'].includes(provider.platform))
		) {
			oauthConfirmProvider = provider;
			oauthConfirmOpen = true;
			return;
		}
		beginProviderConnection(provider);
	}

	function openSetupGuide() {
		if (lastFailedSetup) openDocs(networkSetupGuide(lastFailedSetup.platform));
	}

	function retryConnection() {
		const provider = lastFailedProvider;
		if (provider && providerCanConnect(provider)) handleProviderAction(provider);
		else void loadProviders();
	}

	function confirmOAuthConnection(connectionMode?: 'oauth' | 'instagram_login') {
		const provider = oauthConfirmProvider;
		if (!provider || !providerHasNativeConnection(provider)) return;
		oauthConfirmOpen = false;
		beginProviderConnection(provider, connectionMode);
	}

	async function connectZernio(provider: ProviderEntry | null, method?: 'facebook_login') {
		if (!canConnectWorkspace || !provider?.zernio_available || $auth.sessionExpired) return;
		const request = beginConnectionRequest();
		if (!request) return;
		oauthConfirmOpen = false;
		connectingProviderKey = providerKey(provider);
		try {
			const { data, error, response } = await client.POST('/accounts/zernio/connect', {
				body: {
					workspace_id: request.workspaceID,
					platform: provider.platform,
					...(method && { login_method: method })
				},
				cache: 'no-store'
			});
			if (!isCurrentConnectionRequest(request) || $auth.sessionExpired || !canConnectWorkspace)
				return;
			if (response.status === 429) {
				showConnectError(new UserFacingError(m.error_reason_rate_limited()), undefined, provider);
				return;
			}
			if (!error && provider.platform === 'telegram' && data?.telegram) {
				telegramLogin = { request, challenge: data.telegram };
				return;
			}
			if (error) throw apiProblem({ error, response });
			if (!data?.auth_url || new URL(data.auth_url).protocol !== 'https:') throw new Error();
			onContinue({
				kind: 'external-oauth',
				url: data.auth_url,
				workspaceID: request.workspaceID
			});
		} catch (cause) {
			if (!isCurrentConnectionRequest(request)) return;
			showConnectError(
				new UserFacingError(
					errorStatus(cause) === 424
						? toUserMessage(cause, m.accounts_zernio_connect_failed())
						: m.accounts_zernio_connect_failed()
				),
				undefined,
				provider
			);
		} finally {
			if (isCurrentConnectionRequest(request)) connectingProviderKey = '';
		}
	}

	function beginProviderConnection(
		provider: ProviderEntry,
		connectionMode?: 'oauth' | 'instagram_login'
	) {
		if (isConnectorProvider(provider)) {
			void connectConnector(provider);
			return;
		}
		switch (provider.platform) {
			case 'x':
				connectTwitter();
				break;
			case 'mastodon':
				openCompatModal('mastodon');
				break;
			case 'pixelfed':
				openCompatModal('pixelfed');
				break;
			case 'peertube':
				openFediverseModal('peertube');
				break;
			case 'lemmy':
				openFediverseModal('lemmy');
				break;
			case 'piefed':
				openFediverseModal('piefed');
				break;
			case 'bluesky':
				connectBluesky();
				break;
			case 'devnull':
				connectDevNull();
				break;
			case 'discord':
				connectDiscord();
				break;
			case 'slack':
				slackRequest = beginConnectionRequest();
				break;
			case 'telegram':
				telegramModalOpen = true;
				break;
			default:
				if (usesRedirectOAuth(provider)) {
					void connectOAuthProvider(provider.platform, connectionMode);
				}
		}
	}

	async function connectConnector(provider: ProviderEntry) {
		if (!selectedWorkspaceId || !provider.installation_id) {
			showToast(m.accounts_connect_failed());
			return;
		}
		const request = beginConnectionRequest();
		if (!request) return;
		const workspaceID = request.workspaceID;
		const installationID = provider.installation_id;
		const isCurrentRequest = () => isCurrentConnectionRequest(request);
		connectingProviderKey = providerKey(provider);
		try {
			const { data, error: requestError } = await client.POST(
				'/accounts/connectors/{installation_id}/connections',
				{
					params: { path: { installation_id: installationID } },
					body: { workspace_id: workspaceID }
				}
			);
			if (requestError) throw new Error(m.accounts_connect_failed(), { cause: requestError });
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			clearConnectionFailure();
			onAccountsChanged();
			showToast(
				m.accounts_connector_connected({
					count: data?.account_ids?.length ?? 0
				}),
				undefined,
				'neutral'
			);
		} catch (requestError) {
			if (!isCurrentRequest()) return;
			showConnectError(
				requestError instanceof Error ? requestError : new Error(m.accounts_connect_failed()),
				m.accounts_connect_failed(),
				provider
			);
		} finally {
			if (isCurrentRequest()) connectingProviderKey = '';
		}
	}
</script>

{#if toastMessage}
	<AppToast
		message={toastMessage}
		tone={toastTone}
		onDismiss={clearToast}
		actionHref={toastActionHref || undefined}
		actionLabel={toastActionLabel || undefined}
	/>
{/if}

{#if feedback}
	<AppToast
		message={feedback.message}
		tone={feedback.tone === 'info' ? 'neutral' : feedback.tone}
		onDismiss={onFeedbackDismiss}
		actionLabel={feedback.retry ? m.common_retry() : undefined}
		onAction={feedback.retry}
	/>
{/if}

{#if connectOnly}
	{#if canConnectWorkspace}{@render connectSection()}{/if}
{:else}
	<PageContainer
		title={m.accounts_heading()}
		{loading}
		loadingLayout="sections"
		loadingMessage={m.common_loading()}
		embedded
	>
		{#if !workspaces || workspaces.length === 0}
			<EmptyState
				themeIconRole="users"
				title={m.accounts_no_workspaces_title()}
				actionLabel={m.common_create_workspace()}
				actionHref={links.createWorkspaceHref}
				variant="muted"
			/>
		{:else}
			{#if error}
				<AppToast message={error} tone="error" onDismiss={() => (error = '')} />
			{/if}

			{#if !accountsReady || accounts.length || accountsLoadError || !canConnectWorkspace}
				<section class="mb-10">
					<SectionHeader
						title={m.common_connected_accounts()}
						description={accountsLoadError && !accountsReady
							? undefined
							: m.accounts_connection_summary({
									count: accounts.length,
									workspace: selectedWorkspaceName
								})}
						class="mb-4"
					/>

					{#if accountsLoadError && accountsReady}
						<AppToast
							message={accountsLoadError}
							tone="warning"
							actionLabel={m.common_retry()}
							onAction={() => void loadAccounts()}
						/>
					{:else if accountsLoadError}
						<div data-testid="accounts-load-error">
							<InlineNotice tone="error" message={accountsLoadError}>
								{#snippet actions()}
									<Button
										variant="outline"
										size="sm"
										onclick={() => void loadAccounts()}
										disabled={accountsLoading}
									>
										{m.common_retry()}
									</Button>
								{/snippet}
							</InlineNotice>
						</div>
					{/if}
					{#if accountsLoading && !accountsReady}
						<PageLoading layout="grid" label={m.common_loading()} items={3} />
					{:else if accounts.length}
						{#if showAccountReadiness && publishingReadinessQuery.isError}
							<AppToast
								message={m.accounts_access_failed()}
								tone="warning"
								actionLabel={m.accounts_provider_retry_readiness()}
								onAction={() => void publishingReadinessQuery.refetch()}
							/>
						{/if}
						<div class="-mx-3 grid gap-x-2 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
							{#each listedAccounts as account (account.id)}
								{@const canOpen =
									canEditWorkspace || (canConnectWorkspace && hasXMessaging(account))}
								{@const attention = needsAttention(account)}
								{#snippet card(trigger: Record<string, unknown>)}
									<article
										{...trigger}
										data-testid={`account-card-${account.id}`}
										class={[
											'relative flex min-w-0 flex-col gap-2 rounded-xl p-3',
											arrivedAccountIds.includes(account.id)
												? 'bg-primary/10'
												: attention
													? 'bg-warning/60'
													: canOpen && 'hover:bg-foreground/4'
										]}
									>
										<div class="flex items-center gap-3">
											<SocialAccountAvatar
												name={accountDisplayName(account)}
												platform={account.platform}
												avatarUrl={account.account_avatar_url}
												size="lg"
												class="size-12! shrink-0"
											/>
											<div class="min-w-0 flex-1">
												<h3 class="min-w-0 text-sm font-medium">
													{#if canOpen}
														<button
															type="button"
															class="block min-h-0! max-w-full min-w-0! truncate text-ui-start outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
															dir="auto"
															title={accountDisplayName(account)}
															onclick={() => openEditAccount(account)}
														>
															{accountDisplayName(account)}
														</button>
													{:else}
														<span
															class="block truncate text-ui-start"
															dir="auto"
															title={accountDisplayName(account)}
															>{accountDisplayName(account)}</span
														>
													{/if}
												</h3>
												<p class="truncate text-xs text-muted-foreground">
													{[
														accountPlatformName(account, providerEntries),
														accountServer(account),
														isConnectorAccount(account) ? m.accounts_custom_connector() : '',
														accountFeaturesQuery.data?.has(account.id)
															? m.accounts_analytics_off()
															: ''
													]
														.filter(Boolean)
														.join(' · ')}
												</p>
												{#if !account.is_active}
													<p class="text-xs text-warning-foreground">
														{m.accounts_connection_paused()}
													</p>
												{/if}
											</div>
											{#if canOpen}<ObjectActionsMenu
													bind:open={
														() => actionsOpenFor === account.id,
														(next) => (actionsOpenFor = next ? account.id : '')
													}
													class="relative z-10 min-h-9 min-w-9 text-muted-foreground [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
													label={m.accounts_actions_for({
														account: accountContextLabel(account, providerEntries)
													})}
													entries={accountEntries(account)}
												/>{/if}
										</div>
										{#if account.is_active && account.publishing_backend === 'zernio' && !account.zernio_managed && !account.capability_checked_at}
											<div class="relative z-10 ps-15">
												<p role="status" class="text-xs text-warning-foreground">
													{canConnectWorkspace && zernioAdminProvider
														? m.accounts_zernio_check_connection()
														: m.accounts_zernio_ask_admin()}
												</p>
												{#if canConnectWorkspace && zernioAdminProvider}
													<Button
														variant="outline"
														size="sm"
														class="mt-2 min-h-9 [@media(pointer:coarse)]:min-h-11"
														href="#zernio-settings"
													>
														{m.common_reconnect_account()}
													</Button>
												{/if}
											</div>
										{/if}
										<div class="relative z-10 ps-15 empty:hidden">
											{@render publishingIssue(account)}
										</div>
									</article>
								{/snippet}
								{#if canOpen}
									<ContextMenu.Root
										onOpenChange={(next) => (actionsOpenFor = next ? `${account.id}:menu` : '')}
									>
										<ContextMenu.Trigger>
											{#snippet child({ props })}{@render card(props)}{/snippet}
										</ContextMenu.Trigger>
										<ContextMenu.Content class="min-w-52">
											<ObjectMenuEntries kind="context" entries={accountEntries(account)} />
										</ContextMenu.Content>
									</ContextMenu.Root>
								{:else}
									{@render card({})}
								{/if}
							{/each}
						</div>
					{/if}
				</section>
			{/if}

			{#if showSocialSets && socialSetsQuery.data}
				<section class="mb-10">
					<SectionHeader
						title={m.social_sets_title()}
						description={m.social_sets_hint()}
						class="mb-3"
					>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={() => openSocialSet('')}>
								<ThemeIcon role="add" class="size-4" />
								{m.social_set_new()}
							</Button>
						{/snippet}
					</SectionHeader>
					{#if socialSets.length}
						<ul class="-mx-3">
							{#each socialSets as set (set.id)}
								{@const members = (set.accounts ?? []).flatMap(
									(entry) => accounts.find((a) => a.id === entry.social_account_id) ?? []
								)}
								<li>
									<button
										type="button"
										data-testid={`social-set-${set.id}`}
										class="flex min-h-14 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2 text-start outline-none hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-ring"
										onclick={() => openSocialSet(set.id)}
									>
										<span class="flex min-w-0 flex-1 items-baseline gap-2">
											<span class="truncate text-sm font-medium">{set.name}</span>
											{#if set.is_default}<span class="shrink-0 text-xs text-muted-foreground"
													>{m.social_set_default()}</span
												>{/if}
										</span>
										<span class="sr-only">{accountCountLabel(members.length)}</span>
										<span
											class="isolate flex max-w-full shrink-0 flex-wrap items-center gap-1.5"
											aria-hidden="true"
										>
											{#each members.slice(0, 6) as account, index (account.id)}
												<SocialAccountAvatar
													name={accountDisplayName(account)}
													platform={account.platform}
													avatarUrl={account.account_avatar_url}
													class={index > 2 ? 'max-sm:hidden' : ''}
												/>
											{/each}
											{#if members.length > 3}<span
													class="text-xs text-muted-foreground tabular-nums sm:hidden"
													>+{members.length - 3}</span
												>{/if}
											{#if members.length > 6}<span
													class="text-xs text-muted-foreground tabular-nums max-sm:hidden"
													>+{members.length - 6}</span
												>{/if}
										</span>
									</button>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{/if}

			{#if canConnectWorkspace}
				{@render connectSection()}
			{/if}
		{/if}
	</PageContainer>
{/if}

{#snippet connectSection()}
	<div>
		<!-- The connect dialog already carries this title. -->
		{#if !connectOnly}
			<SectionHeader title={m.accounts_add_channel()} class="mb-4" />
		{/if}

		{#if providersLoadError && providersReady}
			<AppToast
				message={providersLoadError}
				tone="warning"
				actionLabel={m.common_retry()}
				onAction={() => void loadProviders()}
			/>
		{:else if providersLoadError}
			<div data-testid="providers-load-error" class="mb-4">
				<InlineNotice tone="error" message={providersLoadError}>
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							onclick={() => void loadProviders()}
							disabled={providersLoading}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			</div>
		{/if}
		{#if lastFailedMessage}
			<AppToast
				message={lastFailedMessage}
				description={lastFailedSetup?.note}
				tone={lastFailedSetup ? 'warning' : 'error'}
				onDismiss={() => (lastFailedMessage = '')}
				actionLabel={lastFailedSetup
					? canFixServer
						? m.accounts_setup_guide()
						: undefined
					: lastFailedNeedsPlan
						? m.common_open_billing()
						: m.common_retry()}
				actionHref={lastFailedNeedsPlan ? links.billingHref : undefined}
				onAction={lastFailedSetup ? openSetupGuide : retryConnection}
			/>
		{/if}
		{#if providersLoading && !providersReady}
			<PageLoading layout="grid" label={m.common_loading()} items={4} />
		{:else if providersReady && providerEntries.length > 0}
			{#if directProviders.length > 0}
				<div class="@container">
					{#if offeredProviders.popular.length}
						<ul
							class="grid grid-cols-1 gap-2 @md:grid-cols-2 @3xl:grid-cols-3"
							data-testid="provider-list"
						>
							{#each offeredProviders.popular as provider (providerKey(provider))}
								{@render providerTile(provider, true)}
							{/each}
						</ul>
					{/if}
					{#if offeredProviders.more.length}
						{#if offeredProviders.popular.length}
							<h3 class="mt-6 mb-1 text-sm font-medium text-muted-foreground">
								{m.accounts_more_networks()}
							</h3>
						{/if}
						<ul
							class="-mx-2 grid grid-cols-1 gap-x-2 @md:grid-cols-2 @3xl:grid-cols-3"
							data-testid="more-provider-list"
						>
							{#each offeredProviders.more as provider (providerKey(provider))}
								{@render providerTile(provider, false)}
							{/each}
						</ul>
					{/if}
				</div>
			{/if}
			{#if setupRequiredProviders.length > 0}
				<section
					class="mt-6"
					aria-labelledby="unavailable-networks"
					data-testid="unavailable-networks"
				>
					<div class="flex items-start justify-between gap-4">
						<div class="min-w-0">
							<h3 id="unavailable-networks" class="text-sm font-medium text-muted-foreground">
								{m.accounts_unavailable_title()}
							</h3>
							{#if canFixServer || askServerOwner}
								<p class="mt-0.5 text-sm text-muted-foreground">
									{canFixServer ? m.accounts_unavailable_setup() : m.accounts_unavailable_ask()}
								</p>
							{/if}
						</div>
						{#if canFixServer}
							<Button
								href="/settings?tab=configuration"
								variant="outline"
								size="sm"
								class="min-h-9 shrink-0 [@media(pointer:coarse)]:min-h-11"
								>{m.accounts_provider_admin_configure()}</Button
							>
						{/if}
					</div>
					<ul class="mt-2 flex flex-wrap gap-x-5 gap-y-2">
						{#each setupRequiredProviders as provider (providerKey(provider))}
							<li
								data-testid={`provider-card-${providerTestID(provider)}`}
								class="flex min-w-0 items-baseline gap-1.5 text-sm"
							>
								<span class="min-w-0 break-words">{providerTitle(provider)}</span>
								{#if provider.status === 'planned'}
									<span class="text-xs text-muted-foreground">{m.accounts_provider_planned()}</span>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		{/if}
		{#if !connectOnly && canEditWorkspace && selectedWorkspaceId}
			<div class="mt-4">
				{#key selectedWorkspaceId}
					<AccountConnectionLinks
						workspaceID={selectedWorkspaceId}
						networks={connectionProviderEntries
							.filter(
								(p) => p.zernio_available && p.platform !== 'telegram' && p.platform !== 'whatsapp'
							)
							.map((p) => p.platform)}
					/>
				{/key}
			</div>
		{/if}
		{#if !connectOnly && workspace && zernioAdminProvider}
			<div id="zernio-settings" class="mt-6 scroll-mt-20">
				{#key workspace.id}
					<WorkspaceZernioSettings {workspace} />
				{/key}
			</div>
		{/if}
	</div>
{/snippet}

<!-- The whole tile connects. YouTube's own mark is a link, so the button covers the tile from inside. -->
{#snippet providerTile(provider: ProviderEntry, popular: boolean)}
	{@const enabled = providerActionEnabled(provider)}
	{@const connects = providerCanConnect(provider)}
	{@const connecting = connectingProviderKey === providerKey(provider)}
	{@const problem =
		!provider.zernio_available &&
		(provider.status === 'planned' || !providerReadiness(provider).quiet)}
	<li
		data-testid={`provider-card-${providerTestID(provider)}`}
		class={[
			'group/tile relative flex min-w-0 items-center gap-1 rounded-lg pe-3',
			popular ? 'min-h-16 border bg-card' : 'min-h-14',
			enabled
				? 'transition-colors hover:bg-navigation-hover has-[button:active]:bg-muted'
				: !connecting && 'opacity-75'
		]}
	>
		{@render providerIcon(provider.platform)}
		<div class="min-w-0 flex-1 py-2">
			<h3 class="text-sm font-medium">
				<button
					type="button"
					class="block min-h-0! max-w-full min-w-0! truncate text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
					disabled={!enabled}
					aria-label={connects
						? m.accounts_oauth_confirm_title({ platform: providerTitle(provider) })
						: `${providerTitle(provider)}: ${providerActionLabel(provider)}`}
					onclick={() => handleProviderAction(provider)}
				>
					{providerTitle(provider)}
				</button>
			</h3>
			<p
				data-testid={problem ? `provider-readiness-${providerTestID(provider)}` : undefined}
				class={['text-xs text-muted-foreground', !problem && 'truncate']}
			>
				{#if connecting}
					{m.common_connecting()}
				{:else if problem}
					{provider.status === 'planned'
						? providerStatusLabel(provider)
						: providerReadinessMessage(provider)}
				{:else if isConnectorProvider(provider)}
					{providerDescription(provider)}
				{:else}
					{providerConnectionMethod(provider)}
				{/if}
			</p>
		</div>
		{#if connecting}
			<ProtectedIcon
				icon="loading"
				class="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
			/>
		{:else if enabled}
			<ThemeIcon
				role={connects ? 'add' : 'refresh'}
				class="size-4 shrink-0 text-muted-foreground/70 group-hover/tile:text-foreground"
			/>
		{/if}
	</li>
{/snippet}

{#snippet publishingIssue(account: SocialAccount, details = false)}
	{@const needsReconnect = !account.capability_checked_at || !account.is_active}
	{#if account.zernio_managed && (details || needsReconnect)}
		{@const provider = providerEntries.find(
			(entry) =>
				entry.platform === account.platform && entry.zernio_managed && entry.zernio_available
		)}
		{#if provider && canConnectWorkspace}
			<Button
				variant="outline"
				size="sm"
				class="min-h-9 self-start [@media(pointer:coarse)]:min-h-11"
				disabled={!providerActionEnabled(provider)}
				onclick={() => void reconnectAccount(account, provider)}
				>{m.common_reconnect_account()}</Button
			>
		{:else if providersReady && needsReconnect}
			<p role="status" class="text-xs text-warning-foreground">{m.accounts_managed_ask_admin()}</p>
		{/if}
	{:else if canEditWorkspace && account.is_active && !isConnectorAccount(account) && account.publishing_backend !== 'zernio'}
		{@const provider = providerEntries.find(
			(entry) =>
				entry.platform === account.platform &&
				!isConnectorProvider(entry) &&
				providerHasNativeConnection(entry)
		)}
		<AccountPublishingCheck
			readiness={publishingReadinessQuery.data?.get(account.id)}
			platform={accountPlatformName(account, providerEntries)}
			retry={() => publishingReadinessQuery.refetch()}
			reconnect={canConnectWorkspace && provider
				? () => reconnectAccount(account, provider)
				: undefined}
		/>
	{/if}
{/snippet}

{#snippet providerIcon(platform: string)}
	<div class="flex w-14 shrink-0 items-center justify-center">
		{#if platform === 'youtube'}<span class="relative z-10 inline-flex"><YouTubeBrand /></span
			>{:else}<span
				class={`flex size-9 items-center justify-center rounded-full ${getPlatformColor(platform)}`}
				><PlatformIcon
					{platform}
					class={platform === 'lemmy' || platform === 'peertube' || platform === 'pixelfed'
						? 'size-5 text-white'
						: 'size-4.5 text-white'}
				/></span
			>{/if}
	</div>
{/snippet}

<DestructiveConfirmDialog
	bind:open={accountRemovalDialogOpen}
	title={accountRemovalTitle()}
	description={[
		accountRemovalAction ? scheduledPostsNote(accountRemovalAction) : '',
		accountRemovalDescription()
	]
		.filter(Boolean)
		.join(' ')}
	confirmLabel={accountRemovalConfirmLabel()}
	onConfirm={confirmAccountRemoval}
>
	{#snippet stage({ armed, pending })}
		<ConnectStage
			platform={accountRemovalAction?.account.platform ?? ''}
			progress={1}
			broken={armed || pending}
		/>
	{/snippet}
</DestructiveConfirmDialog>

<OAuthConfirmDialog
	bind:open={oauthConfirmOpen}
	provider={oauthConfirmProvider}
	title={oauthConfirmProvider
		? providerTitle(oauthConfirmProvider)
		: m.accounts_callback_social_account()}
	description={oauthConfirmProvider &&
	(isConnectorProvider(oauthConfirmProvider) || oauthConfirmProvider.platform === 'snapchat')
		? providerDescription(oauthConfirmProvider)
		: null}
	onConfirm={confirmOAuthConnection}
	onZernio={(method) => void connectZernio(oauthConfirmProvider, method)}
	onRetry={() => {
		oauthConfirmOpen = false;
		void loadProviders();
	}}
	canConfigure={canFixServer}
/>

{#if slackRequest && canConnectWorkspace && $auth.user?.id === slackRequest.identity.userID}
	{@const request = slackRequest}
	<AccountSlackDialog
		workspaceID={request.workspaceID}
		isCurrent={() => isCurrentConnectionRequest(request)}
		onClose={() => (slackRequest = null)}
		onConnected={(connection) => finishConnection(request, connection, () => (slackRequest = null))}
	/>
{/if}
<CredentialConnectDialog
	bind:open={compatModalOpen}
	platform={compatModalProvider}
	title={compatModalProvider === 'pixelfed'
		? m.accounts_connect_pixelfed()
		: m.accounts_connect_mastodon()}
	description={m.accounts_server_authorization({ action: m.accounts_code() })}
	fields={[
		{
			id: `${compatModalProvider}-server`,
			label: m.accounts_mastodon_server_address(),
			placeholder: compatModalProvider === 'pixelfed' ? 'pixelfed.social' : 'mastodon.social',
			autocomplete: 'url',
			get value() {
				return customCompatInstance;
			},
			set value(next) {
				customCompatInstance = next;
			}
		}
	]}
	loading={customCompatLoading}
	error={compatError}
	onSubmit={connectCustomCompat}
	onErrorDismiss={() => (compatError = '')}
>
	{#snippet actions()}
		<Button variant="outline" type="button" onclick={openCompatCode}>{m.accounts_code()}</Button>
	{/snippet}
</CredentialConnectDialog>

<FediverseConnectDialog
	bind:open={fediverseModalOpen}
	provider={fediverseProvider}
	bind:instance={fediverseInstance}
	bind:username={fediverseUsername}
	bind:password={fediversePassword}
	loading={fediverseLoading}
	error={fediverseError}
	channels={fediverseChannels}
	connectionID={fediverseConnectionID}
	onSubmit={submitFediverseLogin}
	onChannel={submitFediverseChannel}
	onErrorDismiss={() => (fediverseError = '')}
/>

<CredentialConnectDialog
	bind:open={blueskyModalOpen}
	platform="bluesky"
	title={m.accounts_connect_bluesky()}
	description={m.accounts_bluesky_description()}
	fields={[
		{
			id: 'bluesky-handle',
			label: m.accounts_handle(),
			placeholder: 'user.bsky.social',
			autocomplete: 'username',
			get value() {
				return blueskyHandle;
			},
			set value(next) {
				blueskyHandle = next;
			}
		},
		{
			id: 'bluesky-password',
			label: m.accounts_app_password(),
			kind: 'password',
			placeholder: 'xxxx-xxxx-xxxx-xxxx',
			get value() {
				return blueskyAppPassword;
			},
			set value(next) {
				blueskyAppPassword = next;
			}
		}
	]}
	loading={blueskyLoading}
	error={blueskyError}
	onSubmit={submitBlueskyLogin}
	onErrorDismiss={() => (blueskyError = '')}
/>

<CredentialConnectDialog
	bind:open={devnullModalOpen}
	platform="devnull"
	title={m.accounts_connect_devnull()}
	description={m.accounts_devnull_description()}
	fields={[
		{
			id: 'devnull-username',
			label: m.common_username(),
			placeholder: 'octocat',
			autocomplete: 'username',
			get value() {
				return devnullUsername;
			},
			set value(next) {
				devnullUsername = next;
			}
		},
		{
			id: 'devnull-private-key',
			label: m.accounts_devnull_private_key(),
			kind: 'textarea',
			placeholder: m.accounts_devnull_private_key_placeholder(),
			get value() {
				return devnullPrivateKey;
			},
			set value(next) {
				devnullPrivateKey = next;
			}
		}
	]}
	loading={devnullLoading}
	error={devnullError}
	onSubmit={submitDevNullLogin}
	onErrorDismiss={() => (devnullError = '')}
/>

{#if telegramLogin && canConnectWorkspace && isCurrentConnectionRequest(telegramLogin.request) && !$auth.sessionExpired}
	{@const login = telegramLogin}
	<TelegramCodeDialog
		challenge={login.challenge}
		workspaceID={login.request.workspaceID}
		onClose={() => (telegramLogin = null)}
		onConnected={(connection) =>
			finishConnection(login.request, connection, () => (telegramLogin = null))}
	/>
{:else if telegramModalOpen && selectedWorkspaceId}
	{#key selectedWorkspaceId}
		<TelegramConnectionDialog
			workspaceID={selectedWorkspaceId}
			onClose={() => (telegramModalOpen = false)}
			onRefresh={() => loadAccounts()}
		/>
	{/key}
{/if}

<CredentialConnectDialog
	bind:open={discordModalOpen}
	platform="discord"
	wide
	title={m.accounts_connect_discord()}
	description={m.accounts_discord_description()}
	fields={[
		{
			id: 'discord-webhook-url',
			label: m.accounts_discord_webhook_url(),
			kind: 'secret',
			placeholder: 'https://discord.com/api/webhooks/…',
			help: m.accounts_discord_url_help(),
			get value() {
				return discordWebhookUrl;
			},
			set value(next) {
				discordWebhookUrl = next;
			}
		}
	]}
	loading={discordLoading}
	loadingLabel={m.common_verifying()}
	error={discordError}
	onSubmit={() => void submitDiscordWebhook()}
	onErrorDismiss={() => (discordError = '')}
>
	{#snippet intro()}
		{#if discordBotConfigured}
			<div class="space-y-3">
				<p class="text-sm text-muted-foreground">{m.accounts_discord_bot_description()}</p>
				<Button class="w-full" type="button" onclick={connectDiscordBot}>
					{m.accounts_connect_discord_bot()}
				</Button>
			</div>
			<p class="text-sm font-medium text-muted-foreground">
				{m.accounts_discord_webhook_alternative()}
			</p>
		{/if}
	{/snippet}
</CredentialConnectDialog>

<Panel.Root
	bind:open={() => editAccountDialogOpen, (next) => !next && resetAccountEditor()}
	onBeforeClose={() =>
		accountEditDirty && unsavedChanges ? unsavedChanges.confirmDiscard() : true}
>
	<Panel.Content data-testid="account-settings-drawer">
		<Panel.Header title={m.accounts_details()} />
		{#if editingAccount}
			<form
				class="contents"
				onsubmit={(e) => {
					e.preventDefault();
					updateAccountSlug();
				}}
			>
				<Panel.Body class="content-start gap-5" data-testid="account-settings-scroll">
					<div class="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
						<div class="min-w-0 flex-1">
							<SocialAccountIdentity
								name={accountDisplayName(editingAccount)}
								platform={editingAccount.platform}
								platformLabel={accountPlatformName(editingAccount, providerEntries)}
								avatarUrl={editingAccount.account_avatar_url}
								detail={editingAccount.alias?.trim()
									? formatSocialAccountName(
											editingAccount.account_username,
											editingAccount.platform
										)
									: accountKindLabel(editingAccount)}
								size="lg"
							/>
							{#if accountServer(editingAccount)}
								<div class="truncate text-xs text-muted-foreground">
									{m.accounts_server()}: {accountServer(editingAccount)}
								</div>
							{/if}
						</div>
						{#if !isConnectorAccount(editingAccount) && editingAccount.publishing_backend !== 'zernio'}
							<Button
								class="min-h-9 shrink-0 [@media(pointer:coarse)]:min-h-11"
								variant="outline"
								size="sm"
								type="button"
								onclick={() => void refreshAccountMetadata()}
								disabled={accountMetadataRefreshing || editAccountLoading}
								aria-label={m.accounts_refresh_profile_for({
									account: accountContextLabel(editingAccount, providerEntries)
								})}
							>
								{#if accountMetadataRefreshing}
									<ProtectedIcon
										icon="loading"
										class="size-4 animate-spin motion-reduce:animate-none"
									/>
									{m.common_refreshing()}
								{:else}
									<ThemeIcon role="refresh" class="size-4" aria-hidden="true" />
									{m.accounts_refresh_profile()}
								{/if}
							</Button>
						{/if}
					</div>
					{@render publishingIssue(editingAccount, true)}
					<div class="space-y-2">
						<Label for="account-alias">{m.accounts_internal_label()}</Label>
						<Input id="account-alias" maxlength={100} bind:value={editAccountAlias} />
					</div>
					{#if accountMetadataRefreshError}
						<InlineNotice
							tone="error"
							message={accountMetadataRefreshError}
							dismissLabel={m.common_dismiss()}
							onDismiss={() => (accountMetadataRefreshError = '')}
						/>
					{/if}
					{#if hasXMessaging(editingAccount)}
						{#key `${selectedWorkspaceId}:${editingAccount.id}`}
							<XMessagingSettings
								workspaceId={selectedWorkspaceId}
								accountId={editingAccount.id}
								canConnect={canConnectWorkspace}
							/>
						{/key}
					{/if}
					{#if editFeaturesLoading && !editFeaturesReady}
						<SectionLoading rows={3} />
					{:else}
						{#if editFeaturesError}
							<InlineNotice
								tone={editFeaturesReady ? 'warning' : 'error'}
								message={editFeaturesError}
							>
								{#snippet actions()}
									<Button variant="outline" size="sm" onclick={retryEditFeatures}>
										{m.common_retry()}
									</Button>
								{/snippet}
							</InlineNotice>
						{/if}
						{#if editFeaturesReady && editFeatures.filter((f) => f.availability !== 'unsupported').length > 0}
							<section class="space-y-3" aria-labelledby="account-feature-settings-heading">
								<div class="space-y-1">
									<h3 id="account-feature-settings-heading" class="text-sm font-semibold">
										{m.account_features_details_heading()}
									</h3>
								</div>
								<AccountFeaturePresentation
									accountId={editingAccount.id}
									features={editFeatures}
									selections={editFeatureSelections}
									mode="details"
									busy={editAccountLoading}
									externalComments={editExternalCommentSetting}
									externalCommentsChecked={editExternalCommentSelection}
									externalCommentsBusy={editAccountLoading}
									externalCommentsDisabled={!canEditWorkspace}
									onToggleExternalComments={handleEditExternalCommentToggle}
									onToggle={(feature, checked) => {
										editFeatureSelections = {
											...editFeatureSelections,
											[feature]: checked
										};
									}}
								/>
								{#if editExternalCommentsLoadError && editFeatures.some((f) => f.feature === 'engagement' && f.availability === 'available') && editFeatureSelections.engagement}
									<InlineNotice tone="warning" message={editExternalCommentsLoadError}>
										{#snippet actions()}
											<Button
												variant="outline"
												size="sm"
												type="button"
												disabled={editExternalCommentsLoading || editAccountLoading}
												onclick={retryEditExternalComments}
											>
												{m.common_retry()}
											</Button>
										{/snippet}
									</InlineNotice>
								{/if}
							</section>
						{/if}
					{/if}

					{#if selectedWorkspaceId && editingAccount.publishing_backend !== 'zernio'}
						{#key `${selectedWorkspaceId}:${editingAccount.id}`}
							<PostImportSettings
								workspaceID={selectedWorkspaceId}
								accountID={editingAccount.id}
								canEdit={canEditWorkspace}
							/>
						{/key}
					{/if}

					{#if selectedWorkspaceId}
						<AccountCopies
							workspaceID={selectedWorkspaceId}
							accountID={editingAccount.id}
							canManage={workspace?.role === 'admin'}
						/>
					{/if}

					<Disclosure summary={m.accounts_developer_shortcut()} boxed class="bg-muted/10">
						<div class="space-y-3 border-t px-3 py-3">
							<p class="space-y-1 text-xs leading-5 text-muted-foreground">
								<span class="block">{m.accounts_shortcut_example()}</span>
								<code class="block rounded bg-muted px-1 py-0.5 break-all"
									>openpost post create --accounts {editAccountSlug || 'main-x'}</code
								>
							</p>
							<div class="space-y-2">
								<Label for="account-slug">{m.accounts_shortcut()}</Label>
								<Input
									id="account-slug"
									bind:value={editAccountSlug}
									placeholder="main-x"
									pattern={accountSlugPattern}
									aria-describedby="account-slug-hint"
									required
								/>
								<p id="account-slug-hint" class="text-xs text-muted-foreground">
									{m.accounts_shortcut_hint()}
								</p>
							</div>
						</div>
					</Disclosure>

					{#if editAccountError}
						<InlineNotice
							tone="error"
							message={editAccountError}
							dismissLabel={m.common_dismiss()}
							onDismiss={() => (editAccountError = '')}
						/>
					{/if}
				</Panel.Body>
				<Panel.Footer data-testid="account-settings-footer">
					<Panel.Close>
						{#snippet child({ props })}
							<Button {...props} variant="outline" type="button">
								{m.common_cancel()}
							</Button>
						{/snippet}
					</Panel.Close>
					<Button
						type="submit"
						disabled={editAccountLoading || accountMetadataRefreshing || !editAccountSlug.trim()}
					>
						{editAccountLoading ? m.common_saving() : m.accounts_save_details()}
					</Button>
				</Panel.Footer>
			</form>
		{/if}
	</Panel.Content>
</Panel.Root>

{#if showSocialSets}
	<SocialSetPanel
		bind:open={socialSetOpen}
		workspaceId={selectedWorkspaceId}
		accounts={setAccounts}
		capabilities={capabilitiesQuery.data?.capabilities ?? []}
		sets={socialSets}
		setId={socialSetId}
		reload={async () => void (await socialSetsQuery.refetch())}
	/>
{/if}

{#if featureSetup}
	<AccountFeatureSetupDialog
		{...featureSetup}
		{accounts}
		onDone={() => {
			const connected = featureSetup?.accountIds ?? [];
			featureSetup = null;
			onConnected?.(connected);
		}}
	/>
{/if}
