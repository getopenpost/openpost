<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { UserFacingError, toUserMessage } from '#lib/errors.ts';
	import YouTubeBrand from './youtube-brand.svelte';
	import XMessagingSettings from '#lib/components/x-messaging-settings.svelte';
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { client, type SocialAccount, type ProviderInfo } from '#lib/api/client.ts';
	import type { AccountManagementProps } from '#lib/account-management.ts';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import * as Sheet from '#lib/components/ui/sheet/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import CredentialConnectDialog from '#lib/components/credential-connect-dialog.svelte';
	import OAuthConfirmDialog from '#lib/components/oauth-confirm-dialog.svelte';
	import AccountSlackDialog from './account-slack-dialog.svelte';
	import AccountZernioDialog from './account-zernio-dialog.svelte';
	import ZernioMark from './zernio-mark.svelte';
	import FediverseConnectDialog from '#lib/components/fediverse-connect-dialog.svelte';
	import TelegramConnectionDialog from '#lib/components/telegram-connection-dialog.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		formatAccountPlatformLabel,
		formatSocialAccountName,
		getPlatformName,
		getPlatformColor
	} from '#lib/utils.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { continuationHrefForNormalizedConnection } from '#lib/account-management-route.ts';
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
		providerDescription,
		providerNeedsAdminSetup,
		providerReadiness,
		providerReadinessMessage,
		providerStatusClass,
		providerStatusLabel,
		providerTitle
	} from './account-presentation';
	import { m } from '#lib/paraglide/messages.js';
	import AccountFeaturePresentation from '#lib/components/account-feature-presentation.svelte';
	import PostImportSettings from '#lib/components/post-import-settings.svelte';
	import type { components } from '#lib/api/types.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import {
		accountRemovalKinds,
		grantDestinationCount,
		type AccountRemovalKind
	} from '#lib/account-removal.ts';
	import {
		presentProviderReadiness,
		type ProviderReadinessPresentation
	} from '#lib/provider-readiness.ts';
	import {
		accountCatalogQueryKeys,
		accountFeaturesQueryOptions,
		accountProvidersQueryOptions,
		featureQueryKeys,
		OpenPostQueryError,
		openPostQueryKeys,
		publicProfileQueryKeys,
		workspaceAccountsQueryOptions
	} from '@openpost/query-catalog';
	import {
		accountCatalogQueryAPI,
		invalidateAccountMutationDependencies
	} from '#lib/query/accounts.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	type ProviderEntry = ProviderInfo;
	let {
		workspace,
		accountId = '',
		workspaces,
		links,
		loading = false,
		showInstanceSettings = false,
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

	let embedded = true;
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
	let fediverseChannel = $state('');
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
	let setupRequiredOpen = $state(false);
	let connectingInstallationID = $state('');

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
	let discordWebhookUrl = $state('');
	let discordLoading = $state(false);
	let discordError = $state('');
	let oauthConfirmOpen = $state(false);
	let oauthConfirmProvider = $state.raw<ProviderEntry | null>(null);
	let slackRequest = $state.raw<ConnectionRequest | null>(null);
	let zernioRequest = $state.raw<(ConnectionRequest & { configured: boolean }) | null>(null);
	const zernioAdminProvider = $derived(providerEntries.find((provider) => provider.zernio_manage));

	let editAccountDialogOpen = $state(false);
	let editingAccount = $state<SocialAccount | null>(null);
	let editingWorkspaceID = '';
	let editRequestSequence = 0;
	let editAccountSlug = $state('');
	let editAccountAlias = $state('');
	let editFeatureSelections = $state<Record<string, boolean>>({});
	let editFeatures = $state<components['schemas']['FeatureStateResponse'][]>([]);
	let editFeaturesReady = $state(false);
	let editFeaturesLoading = $state(false);
	let editFeaturesError = $state('');
	let editFeaturesInitial = $state<Record<string, boolean>>({});
	const unsavedChanges = getOptionalUnsavedChanges();
	const accountEditDirty = $derived(
		Boolean(
			editingAccount &&
			(editAccountSlug !== accountSlug(editingAccount) ||
				editAccountAlias !== (editingAccount.alias ?? '') ||
				JSON.stringify(editFeatureSelections) !== JSON.stringify(editFeaturesInitial))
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
		lastFailedMessage = message;
		showToast(
			message,
			needsBilling && canOpenPlan
				? { href: links.billingHref, label: m.common_open_billing() }
				: undefined
		);
	}

	function clearConnectionFailure() {
		lastFailedProvider = null;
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
	let setupRequiredProviders = $derived(connectionProviderEntries.filter(providerNeedsAdminSetup));
	let providerSearch = $state('');
	let visibleProviders = $derived.by(() => {
		const query = providerSearch.trim().toLowerCase();
		if (!query) return directProviders;
		return directProviders.filter(
			(provider) =>
				providerTitle(provider).toLowerCase().includes(query) ||
				(provider.zernio_available && 'zernio'.includes(query)) ||
				providerDescription(provider).toLowerCase().includes(query)
		);
	});
	let discordBotConfigured = $derived(
		providerEntries
			.find((provider) => provider.platform === 'discord')
			?.configured_connection_modes?.includes('bot') ?? false
	);
	let hasConnectionFailure = $derived(Boolean(lastFailedMessage || providersLoadError));
	let viewerIsInstanceAdmin = $derived(showInstanceSettings);

	function hasXMessaging(account: SocialAccount) {
		return account.platform === 'x' && account.publishing_backend !== 'zernio';
	}

	function canRemoveAccount(account: SocialAccount) {
		return (
			canEditWorkspace && (account.publishing_backend !== 'zernio' || Boolean(zernioAdminProvider))
		);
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
		editAccountDialogOpen = true;
		await loadEditFeatures(account, workspaceID, requestSequence);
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

	async function loadEditFeatures(
		account: SocialAccount,
		workspaceID: string,
		requestSequence: number,
		refresh = false
	) {
		const options = accountFeaturesQueryOptions(featureQueryAPI, workspaceID, [account.id]);
		const cachedFeatures = queryClient.getQueryData<
			components['schemas']['FeatureStateResponse'][]
		>(options.queryKey);
		editFeaturesReady = cachedFeatures !== undefined;
		if (cachedFeatures !== undefined && !accountEditDirty) applyEditFeatures(cachedFeatures);
		editFeaturesLoading = !editFeaturesReady;
		editFeaturesError = '';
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
			if (!accountEditDirty) applyEditFeatures(features);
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
				editFeatures = [];
				editFeaturesReady = false;
				editFeatureSelections = {};
				editFeaturesInitial = {};
			}
			editFeaturesError = toUserMessage(e, m.account_setup_error_load_failed());
		} finally {
			if (requestSequence === editRequestSequence) editFeaturesLoading = false;
		}
	}

	function retryEditFeatures() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		if (!account || !workspaceID) return;
		void loadEditFeatures(account, workspaceID, editRequestSequence, true);
	}

	function resetAccountEditor() {
		editRequestSequence += 1;
		editAccountDialogOpen = false;
		editingAccount = null;
		editingWorkspaceID = '';
		editFeatures = [];
		editFeaturesReady = false;
		editFeatureSelections = {};
		editFeaturesInitial = {};
		editFeaturesLoading = false;
		editAccountLoading = false;
		accountMetadataRefreshing = false;
	}

	async function handleEditAccountDialogOpen(nextOpen: boolean) {
		if (!nextOpen && accountEditDirty && unsavedChanges && !(await unsavedChanges.confirmDiscard()))
			return;
		if (nextOpen) editAccountDialogOpen = true;
		else resetAccountEditor();
	}

	async function updateAccountSlug() {
		const account = editingAccount;
		const workspaceID = editingWorkspaceID;
		const requestSequence = editRequestSequence;
		const identity = auth.captureIdentity();
		if (!account || !workspaceID || !identity || accountMetadataRefreshing) return;
		const slug = editAccountSlug.trim();
		const featureChoices = editFeatures
			.filter((feature) => feature.availability !== 'unsupported')
			.map((feature) => ({
				account_id: account.id,
				feature: feature.feature,
				enabled: Boolean(editFeatureSelections[feature.feature]),
				source: 'user_save' as const
			}));
		const isCurrentEditor = () =>
			requestSequence === editRequestSequence &&
			actorIsCurrent(identity) &&
			selectedWorkspaceId === workspaceID &&
			editingWorkspaceID === workspaceID &&
			editingAccount?.id === account.id;
		editAccountLoading = true;
		editAccountError = '';
		try {
			const { error: err } = await client.PATCH('/accounts/{account_id}', {
				params: { path: { account_id: account.id } },
				body: {
					slug,
					alias: editAccountAlias.trim()
				}
			});
			if (err) throw new Error(m.accounts_update_slug_failed(), { cause: err });
			if (!actorIsCurrent(identity)) return;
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
				await queryClient.invalidateQueries({ queryKey: featureQueryKeys.all(workspaceID) });
				await queryClient.invalidateQueries({
					queryKey: openPostQueryKeys.accounts(workspaceID),
					exact: true
				});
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
				failureMessage = accountMetadataRefreshErrorMessage(response.status);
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

	function accountMetadataRefreshErrorMessage(status: number): string {
		switch (status) {
			case 403:
				return m.accounts_refresh_profile_forbidden();
			case 409:
				return m.accounts_refresh_profile_conflict();
			case 501:
				return m.accounts_refresh_profile_unavailable();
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
			zernioRequest = null;
			blueskyModalOpen = false;
			blueskyLoading = false;
			blueskyError = '';
			discordModalOpen = false;
			telegramModalOpen = false;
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
			connectingInstallationID = '';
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
		fediverseChannel = '';
		fediverseError = '';
		fediverseChannels = [];
		fediverseConnectionID = '';
		fediverseModalOpen = true;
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
				password: fediversePassword,
				channel: fediverseChannel.trim() || undefined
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
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			fediverseModalOpen = false;
			if (onConnected) {
				onAccountsChanged();
				onConnected(data?.account_ids ?? []);
				return;
			}
			if (data?.open_fresh_composer) {
				await goto(
					resolveAppPath(
						continuationHrefForNormalizedConnection({
							workspaceID: data.workspace_id,
							accountIDs: data.account_ids ?? [],
							openFreshComposer: data.open_fresh_composer
						})
					)
				);
				return;
			}
			onAccountsChanged();
		} catch (e) {
			if (!isCurrentRequest()) return;
			// The dialog that caused the failure is its only surface.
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
		const workspaceID = request.workspaceID;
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
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			fediverseModalOpen = false;
			if (onConnected) {
				onAccountsChanged();
				onConnected(data?.account_ids ?? []);
				return;
			}
			if (data?.open_fresh_composer) {
				await goto(
					resolveAppPath(
						continuationHrefForNormalizedConnection({
							workspaceID: data.workspace_id,
							accountIDs: data.account_ids ?? [],
							openFreshComposer: data.open_fresh_composer
						})
					)
				);
				return;
			}
			onAccountsChanged();
		} catch (e) {
			if (!isCurrentRequest()) return;
			fediverseError = toUserMessage(e, m.accounts_login_failed());
		} finally {
			if (isCurrentRequest()) fediverseLoading = false;
		}
	}

	async function connectBluesky() {
		if (!selectedWorkspaceId) {
			showToast(m.accounts_create_workspace_first());
			return;
		}
		clearToast();
		blueskyHandle = '';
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
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			blueskyModalOpen = false;
			if (onConnected) {
				onAccountsChanged();
				onConnected(data?.account_ids ?? []);
				return;
			}
			if (data?.open_fresh_composer) {
				await goto(
					resolveAppPath(
						continuationHrefForNormalizedConnection({
							workspaceID: data.workspace_id,
							accountIDs: data.account_ids ?? [],
							openFreshComposer: data.open_fresh_composer
						})
					)
				);
				return;
			}
			onAccountsChanged();
		} catch (e) {
			if (!isCurrentRequest()) return;
			// The dialog that caused the failure is its only surface.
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
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			devnullModalOpen = false;
			devnullPrivateKey = '';
			if (onConnected) {
				onAccountsChanged();
				onConnected(data?.account_ids ?? []);
				return;
			}
			if (data?.open_fresh_composer) {
				await goto(
					resolveAppPath(
						continuationHrefForNormalizedConnection({
							workspaceID: data.workspace_id,
							accountIDs: data.account_ids ?? [],
							openFreshComposer: data.open_fresh_composer
						})
					)
				);
				return;
			}
			onAccountsChanged();
		} catch (e) {
			if (!isCurrentRequest()) return;
			// The dialog that caused the failure is its only surface.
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
			await refreshAccountsAfterMutation(workspaceID, request.identity, isCurrentRequest);
			if (!isCurrentRequest()) return;
			discordModalOpen = false;
			if (onConnected) {
				onAccountsChanged();
				onConnected(data?.account_ids ?? []);
				return;
			}
			if (data?.open_fresh_composer) {
				await goto(
					resolveAppPath(
						continuationHrefForNormalizedConnection({
							workspaceID: data.workspace_id,
							accountIDs: data.account_ids ?? [],
							openFreshComposer: data.open_fresh_composer
						})
					)
				);
				return;
			}
			onAccountsChanged();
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

	function providerActionEnabled(provider: ProviderEntry): boolean {
		if (
			connectingInstallationID !== provider.installation_id &&
			(providerCanConnect(provider) || providerReadiness(provider).action === 'retry')
		) {
			return true;
		}
		// Instance admins can set up gated providers themselves in instance
		// settings, so keep the action reachable instead of disabled.
		return (
			viewerIsInstanceAdmin &&
			provider.status !== 'planned' &&
			(providerReadiness(provider).action === 'configure' ||
				providerReadiness(provider).action === 'contact_admin')
		);
	}

	function providerActionLabel(provider: ProviderEntry): string {
		if (connectingInstallationID && connectingInstallationID === provider.installation_id) {
			return m.common_connecting();
		}
		if (providerCanConnect(provider)) return m.common_connect();
		if (provider.status === 'planned') return m.accounts_provider_planned();
		switch (providerReadiness(provider).action) {
			case 'retry':
				return m.accounts_provider_retry_readiness();
			case 'reconnect':
				return m.common_reconnect_account();
			case 'configure':
			case 'contact_admin':
			default:
				return viewerIsInstanceAdmin
					? m.accounts_provider_admin_configure()
					: m.accounts_provider_ask_admin();
		}
	}

	function handleProviderAction(provider: ProviderEntry) {
		if (providerCanConnect(provider)) {
			connectProvider(provider);
			return;
		}
		const action = providerReadiness(provider).action;
		if (viewerIsInstanceAdmin && (action === 'configure' || action === 'contact_admin')) {
			void goto(resolveAppPath('/settings?tab=configuration'));
			return;
		}
		if (action === 'retry') {
			clearConnectionFailure();
			void loadProviders();
		}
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
		if (!providerCanConnect(provider)) return;
		clearConnectionFailure();
		if (
			!isConnectorProvider(provider) &&
			(usesRedirectOAuth(provider) ||
				provider.zernio_available ||
				provider.platform === 'mastodon' ||
				provider.platform === 'pixelfed')
		) {
			oauthConfirmProvider = provider;
			oauthConfirmOpen = true;
			return;
		}
		beginProviderConnection(provider);
	}

	function confirmOAuthConnection(connectionMode?: 'oauth' | 'instagram_login') {
		const provider = oauthConfirmProvider;
		if (!provider || !providerHasNativeConnection(provider)) return;
		oauthConfirmOpen = false;
		beginProviderConnection(provider, connectionMode);
	}

	async function connectZernio(method?: 'facebook_login') {
		const provider = oauthConfirmProvider;
		if (!canConnectWorkspace || !provider?.zernio_available || $auth.sessionExpired) return;
		const request = beginConnectionRequest();
		if (!request) return;
		oauthConfirmOpen = false;
		try {
			const { data, error } = await client.POST('/accounts/zernio/connect', {
				body: {
					workspace_id: request.workspaceID,
					platform: provider.platform,
					...(method && { login_method: method })
				},
				cache: 'no-store'
			});
			if (!isCurrentConnectionRequest(request) || $auth.sessionExpired || !canConnectWorkspace)
				return;
			if (error || !data?.auth_url || new URL(data.auth_url).protocol !== 'https:') {
				throw new Error();
			}
			onContinue({
				kind: 'external-oauth',
				url: data.auth_url,
				workspaceID: request.workspaceID
			});
		} catch {
			if (!isCurrentConnectionRequest(request)) return;
			showConnectError(
				new UserFacingError(m.accounts_zernio_connect_failed()),
				undefined,
				provider
			);
		}
	}

	function openZernioSettings() {
		if (!zernioAdminProvider || !canConnectWorkspace) return;
		const request = beginConnectionRequest();
		if (!request) return;
		oauthConfirmOpen = false;
		zernioRequest = { ...request, configured: Boolean(zernioAdminProvider.zernio_configured) };
	}

	async function finishZernioSettings(request: ConnectionRequest) {
		if (!actorIsCurrent(request.identity)) return;
		const current = () => isCurrentConnectionRequest(request);
		await Promise.all([
			refreshAccountsAfterMutation(request.workspaceID, request.identity, current),
			queryClient.invalidateQueries({
				queryKey: accountCatalogQueryKeys.providers(request.workspaceID),
				exact: true
			})
		]);
		if (!current()) return;
		zernioRequest = null;
		onAccountsChanged();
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
		connectingInstallationID = installationID;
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
			if (isCurrentRequest()) connectingInstallationID = '';
		}
	}
</script>

{#if toastMessage}
	<AppToast
		message={toastMessage}
		tone={toastTone}
		onDismiss={clearToast}
		dismissLabel={m.common_dismiss()}
		actionHref={toastActionHref || undefined}
		actionLabel={toastActionLabel || undefined}
	/>
{/if}

{#if feedback}
	<div class={embedded ? 'mb-6' : 'mx-auto w-full max-w-6xl px-4 pt-5 sm:px-6 lg:px-8'}>
		<InlineNotice
			tone={feedback.tone}
			message={feedback.message}
			class="[overflow-wrap:anywhere]"
			dismissLabel={m.common_dismiss()}
			onDismiss={onFeedbackDismiss}
		>
			{#snippet actions()}
				{#if feedback?.retry}
					<Button variant="outline" size="sm" onclick={feedback.retry}>{m.common_retry()}</Button>
				{/if}
			{/snippet}
		</InlineNotice>
	</div>
{/if}

{#if connectOnly}
	{#if canConnectWorkspace}{@render connectSection()}{/if}
{:else}
	<PageContainer
		title={m.accounts_heading()}
		themeIconRole="users"
		{loading}
		loadingLayout="sections"
		loadingMessage={m.common_loading()}
		{embedded}
	>
		<div class={embedded ? 'min-w-0' : 'grid min-w-0 gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]'}>
			<div class:min-w-0={!embedded} class="min-w-0">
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
						<InlineNotice
							tone="error"
							message={error}
							dismissLabel={m.common_dismiss()}
							onDismiss={() => (error = '')}
							class="mb-6"
						/>
					{/if}

					<!-- Connected Accounts -->
					<div class={accountsReady && accounts.length === 0 ? '' : 'mb-10'}>
						{#if !(accountsReady && accounts.length === 0)}<SectionHeader
								title={m.common_connected_accounts()}
								description={accountsLoadError && !accountsReady
									? undefined
									: m.accounts_connection_summary({
											count: accounts.length,
											workspace: selectedWorkspaceName
										})}
								class="mb-4"
							/>{/if}

						{#if accountsLoadError}
							<div data-testid="accounts-load-error">
								<InlineNotice
									tone={accountsReady ? 'warning' : 'error'}
									message={accountsLoadError}
								>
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
						{:else if accountsReady}
							<div
								class="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 xl:grid-cols-3"
							>
								{#each accounts as account (account.id)}
									<article
										data-testid={`account-card-${account.id}`}
										class="flex flex-col gap-3 bg-background p-4"
									>
										<div class="flex items-start gap-3">
											<div class="flex min-w-0 flex-1 flex-wrap items-start gap-x-2 gap-y-1">
												<h3 class="min-w-0 flex-1">
													<SocialAccountIdentity
														name={accountDisplayName(account)}
														platform={account.platform}
														platformLabel={accountPlatformName(account, providerEntries)}
														avatarUrl={account.account_avatar_url}
														size="lg"
													/>
												</h3>
												<div class="flex shrink-0 items-center gap-2 pt-0.5">
													{#if isConnectorAccount(account)}
														<Badge
															class="shrink-0 rounded-full border-border bg-muted text-xs whitespace-nowrap text-muted-foreground shadow-none"
														>
															{m.accounts_custom_connector()}
														</Badge>
													{/if}
													{#if !account.is_active}
														<Tip label={m.accounts_connection_paused()}>
															{#snippet trigger(tipProps)}
																<span
																	{...tipProps}
																	tabindex="-1"
																	role="img"
																	class="size-1.5 rounded-full bg-amber-500"
																	aria-label={m.accounts_connection_paused()}
																></span>
															{/snippet}
														</Tip>
													{/if}
												</div>
											</div>
											{#if canEditWorkspace || (canConnectWorkspace && hasXMessaging(account))}<DropdownMenu.Root
												>
													<DropdownMenu.Trigger>
														{#snippet child({ props })}
															<Button
																{...props}
																variant="ghost"
																size="icon-sm"
																class="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
																aria-label={m.accounts_actions_for({
																	account: accountContextLabel(account, providerEntries)
																})}
															>
																<ThemeIcon role="more-horizontal" class="size-4" />
															</Button>
														{/snippet}
													</DropdownMenu.Trigger>
													<DropdownMenu.Content align="end" class="w-64">
														{#if hasXMessaging(account)}
															<DropdownMenu.Item onclick={() => openEditAccount(account)}
																>{m.x_messaging_manage()}</DropdownMenu.Item
															>
														{/if}
														<DropdownMenu.Item onclick={() => openEditAccount(account)}
															>{m.accounts_details()}</DropdownMenu.Item
														>
														{#if canRemoveAccount(account)}<DropdownMenu.Separator />
															{#each accountRemovalKinds(account) as kind (kind)}
																<DropdownMenu.Item
																	variant="destructive"
																	onclick={() => requestAccountRemoval(account, kind)}
																>
																	{accountRemovalActionLabel(account, kind)}
																</DropdownMenu.Item>
															{/each}{/if}
													</DropdownMenu.Content>
												</DropdownMenu.Root>{/if}
										</div>
										{#if account.is_active && account.publishing_backend === 'zernio' && !account.capability_checked_at}
											{#if canConnectWorkspace && zernioAdminProvider}
												<InlineNotice tone="warning" size="compact">
													<p>{m.accounts_zernio_check_connection()}</p>
													<Button
														variant="link"
														class="mt-1 h-auto min-h-9 px-0 text-current"
														onclick={openZernioSettings}
													>
														{m.common_reconnect_account()}
													</Button>
												</InlineNotice>
											{:else}
												<InlineNotice
													tone="warning"
													size="compact"
													message={m.accounts_zernio_ask_admin()}
												/>
											{/if}
										{/if}
										{#if accountServer(account) || !account.is_active}
											<div
												class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
											>
												{#if accountServer(account)}
													<span class="truncate"
														>{m.accounts_server()}: {accountServer(account)}</span
													>
												{/if}
												{#if !account.is_active}
													<span class="text-amber-700 dark:text-amber-300"
														>{m.accounts_connection_paused()}</span
													>
												{/if}
											</div>
										{/if}
									</article>
								{/each}
							</div>
						{/if}
					</div>

					{#if canConnectWorkspace}
						{@render connectSection()}
					{/if}
				{/if}
			</div>
		</div>
	</PageContainer>
{/if}

{#snippet connectSection()}
	<!-- Connect a Platform -->
	<div>
		<SectionHeader title={m.accounts_add_channel()} class="mb-4" />

		{#if providersLoadError}
			<div data-testid="providers-load-error" class="mb-4">
				<InlineNotice tone={providersReady ? 'warning' : 'error'} message={providersLoadError}>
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
			<div data-testid="provider-connection-error" class="mb-4">
				<InlineNotice tone="error" message={lastFailedMessage}>
					{#snippet actions()}
						<div class="flex gap-2">
							{#if lastFailedProvider && providerCanConnect(lastFailedProvider)}
								<Button size="sm" onclick={() => handleProviderAction(lastFailedProvider!)}>
									{m.common_retry()}
								</Button>
							{:else}
								<Button
									variant="outline"
									size="sm"
									onclick={() => void loadProviders()}
									disabled={providersLoading}
								>
									{m.common_retry()}
								</Button>
							{/if}
							<Button variant="ghost" size="sm" onclick={clearConnectionFailure}>
								{m.common_dismiss()}
							</Button>
						</div>
					{/snippet}
				</InlineNotice>
			</div>
		{/if}
		{#if providersLoading && !providersReady}
			<PageLoading layout="grid" label={m.common_loading()} items={4} />
		{:else if providersReady && providerEntries.length > 0}
			{#if directProviders.length > 0 || zernioAdminProvider}
				<div class="mb-4 flex flex-wrap items-center gap-2">
					{#if directProviders.length > 0}
						<Input
							type="search"
							value={providerSearch}
							oninput={(event) => (providerSearch = event.currentTarget.value)}
							placeholder={m.accounts_search_providers()}
							aria-label={m.accounts_search_providers()}
							class="h-11 sm:h-9 sm:max-w-72"
							data-testid="provider-search"
						/>
					{/if}
					{#if zernioAdminProvider}
						<Button
							variant="outline"
							class="min-h-11 w-full gap-2 sm:min-h-9 sm:w-auto"
							size="sm"
							onclick={openZernioSettings}
						>
							<ZernioMark />
							{zernioAdminProvider.zernio_configured || zernioAdminProvider.zernio_server_key
								? m.accounts_zernio_connect_manage()
								: m.accounts_zernio_connect_setup()}
						</Button>
					{/if}
				</div>
			{/if}
			{#if directProviders.length > 0}
				{#if visibleProviders.length === 0}
					<p class="py-6 text-center text-sm text-muted-foreground">
						{m.accounts_no_providers_match()}
					</p>
				{:else}
					<ul
						class="@container divide-y overflow-hidden rounded-lg border bg-card"
						data-testid="provider-list"
					>
						{#each visibleProviders as provider (providerKey(provider))}
							<li
								data-testid={`provider-card-${providerTestID(provider)}`}
								class="flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-navigation-hover {providerCanConnect(
									provider
								) || provider.platform === 'youtube'
									? ''
									: 'opacity-75'}"
							>
								{@render providerIcon(provider.platform)}
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-2">
										<h3 class="text-sm font-medium">
											{providerTitle(provider)}
										</h3>
										{#if isConnectorProvider(provider) || (!provider.zernio_available && (provider.status === 'planned' || !providerReadiness(provider).quiet))}
											<Badge
												class="rounded-full px-2 py-0.5 text-xs shadow-none {providerStatusClass(
													provider
												)}"
											>
												{providerStatusLabel(provider)}
											</Badge>
										{/if}
									</div>
									{#if isConnectorProvider(provider)}
										<p class="truncate text-sm text-muted-foreground">
											{providerDescription(provider)}
										</p>
									{/if}
									{#if provider.zernio_available && !providerHasNativeConnection(provider)}
										<p class="flex items-center gap-1 text-xs leading-5 text-muted-foreground">
											<ZernioMark />
											{m.accounts_zernio_platform({ platform: providerTitle(provider) })}
										</p>
									{:else if provider.status !== 'planned' && !providerReadiness(provider).quiet}
										<p
											data-testid={`provider-readiness-${providerTestID(provider)}`}
											class="mt-0.5 text-xs leading-5 text-muted-foreground"
										>
											{providerReadinessMessage(provider)}
										</p>
									{/if}
								</div>
								<Button
									variant={providerCanConnect(provider) ? 'outline' : 'ghost'}
									class="min-h-11 shrink-0 sm:min-h-9"
									onclick={() => handleProviderAction(provider)}
									size="sm"
									disabled={!providerActionEnabled(provider)}
								>
									{#if connectingInstallationID === provider.installation_id}
										<ProtectedIcon
											icon="loading"
											class="size-4 animate-spin motion-reduce:animate-none"
										/>
									{/if}
									{providerActionLabel(provider)}
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			{/if}
			{#if setupRequiredProviders.length > 0}
				<Disclosure
					summary={`${m.accounts_provider_admin_required()} · ${setupRequiredProviders.length}`}
					bind:open={setupRequiredOpen}
					boxed
					class="mt-4 bg-muted/10"
				>
					{#snippet summaryEnd()}
						<span class="text-xs font-normal text-muted-foreground"
							>{setupRequiredOpen ? m.common_hide() : m.image_editor_show()}</span
						>
					{/snippet}
					<div class="border-t px-3 py-3">
						<p class="mb-3 text-xs text-muted-foreground">
							{viewerIsInstanceAdmin
								? m.accounts_provider_admin_enable_self()
								: m.accounts_provider_admin_enable()}
						</p>
						<div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
							{#each setupRequiredProviders as provider (providerKey(provider))}
								<div
									data-testid={`provider-card-${providerTestID(provider)}`}
									class="flex h-full min-h-28 flex-col rounded-lg border bg-card p-4 {provider.platform ===
									'youtube'
										? ''
										: 'opacity-75'}"
								>
									<div class="flex items-start gap-3">
										{@render providerIcon(provider.platform)}
										<div class="min-w-0 flex-1">
											<div class="flex flex-wrap items-center gap-2">
												<h3 class="text-sm font-medium">
													{providerTitle(provider)}
												</h3>
												<span
													class="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium {providerStatusClass(
														provider
													)}"
												>
													{providerStatusLabel(provider)}
												</span>
											</div>
											<p
												data-testid={`provider-readiness-${providerTestID(provider)}`}
												class="mt-1 text-xs leading-5 text-muted-foreground"
											>
												{providerReadinessMessage(provider)}
											</p>
										</div>
									</div>
									<Button
										class="mt-3 min-h-11 self-end sm:min-h-9"
										onclick={() => handleProviderAction(provider)}
										size="sm"
										disabled={!providerActionEnabled(provider)}
									>
										{providerActionLabel(provider)}
									</Button>
								</div>
							{/each}
						</div>
					</div>
				</Disclosure>
			{/if}
		{/if}
	</div>
{/snippet}

{#snippet providerIcon(platform: string)}
	<div class="flex w-14 shrink-0 items-center justify-center">
		{#if platform === 'youtube'}<YouTubeBrand />{:else}<span
				class={`flex size-10 items-center justify-center rounded-full ${getPlatformColor(platform)}`}
				><PlatformIcon {platform} class="size-4 text-white" /></span
			>{/if}
	</div>
{/snippet}

<DestructiveConfirmDialog
	bind:open={accountRemovalDialogOpen}
	title={accountRemovalTitle()}
	description={accountRemovalDescription()}
	confirmLabel={accountRemovalConfirmLabel()}
	onConfirm={confirmAccountRemoval}
/>

<OAuthConfirmDialog
	bind:open={oauthConfirmOpen}
	provider={oauthConfirmProvider}
	title={oauthConfirmProvider
		? providerTitle(oauthConfirmProvider)
		: m.accounts_callback_social_account()}
	description={oauthConfirmProvider && isConnectorProvider(oauthConfirmProvider)
		? providerDescription(oauthConfirmProvider)
		: null}
	onConfirm={confirmOAuthConnection}
	onZernio={connectZernio}
	onRetry={() => {
		oauthConfirmOpen = false;
		void loadProviders();
	}}
	canConfigure={viewerIsInstanceAdmin || Boolean($auth.user?.is_admin)}
/>

{#if slackRequest && canConnectWorkspace && $auth.user?.id === slackRequest.identity.userID}
	{@const request = slackRequest}
	<AccountSlackDialog
		workspaceID={request.workspaceID}
		isCurrent={() => isCurrentConnectionRequest(request)}
		onClose={() => (slackRequest = null)}
		onConnected={async (connection) => {
			if (!actorIsCurrent(request.identity)) return;
			const current = () => isCurrentConnectionRequest(request);
			await refreshAccountsAfterMutation(request.workspaceID, request.identity, current);
			if (!current()) return;
			slackRequest = null;
			onAccountsChanged();
			if (onConnected) onConnected(connection.accountIDs);
			else if (connection.openFreshComposer) {
				await goto(resolveAppPath(continuationHrefForNormalizedConnection(connection)));
			}
		}}
	/>
{/if}
{#if zernioRequest && zernioAdminProvider && canConnectWorkspace && $auth.user?.id === zernioRequest.identity.userID}
	{@const request = zernioRequest}
	<AccountZernioDialog
		workspaceID={request.workspaceID}
		serverKey={Boolean(zernioAdminProvider.zernio_server_key)}
		configured={request.configured}
		isCurrent={() => isCurrentConnectionRequest(request)}
		onClose={() => (zernioRequest = null)}
		onChange={() => finishZernioSettings(request)}
		onRefresh={() =>
			refreshAccountsAfterMutation(request.workspaceID, request.identity, () =>
				isCurrentConnectionRequest(request)
			)}
	/>
{/if}

<CredentialConnectDialog
	bind:open={compatModalOpen}
	title={compatModalProvider === 'pixelfed'
		? m.accounts_connect_pixelfed()
		: m.accounts_connect_mastodon()}
	fields={[
		{
			id: `${compatModalProvider}-server`,
			label:
				compatModalProvider === 'pixelfed'
					? m.accounts_mastodon_server_address()
					: m.accounts_mastodon_server_address(),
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
	bind:channel={fediverseChannel}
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

{#if telegramModalOpen && selectedWorkspaceId}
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
	wide
	title={m.accounts_connect_discord()}
	description={m.accounts_discord_description()}
	fields={[
		{
			id: 'discord-webhook-url',
			label: m.accounts_discord_webhook_url(),
			kind: 'password',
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
			<div class="space-y-3 rounded-md border p-4">
				<div class="space-y-1">
					<p class="font-medium">{m.accounts_connect_discord_bot()}</p>
					<p class="text-sm text-muted-foreground">{m.accounts_discord_bot_description()}</p>
				</div>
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

<Sheet.Root open={editAccountDialogOpen} onOpenChange={handleEditAccountDialogOpen}>
	<Sheet.Content
		side="right"
		class="w-full! gap-0 overflow-hidden p-0 sm:max-w-lg!"
		data-testid="account-settings-drawer"
	>
		<Sheet.Header class="shrink-0 border-b px-4 py-4 pe-16 text-start sm:px-5">
			<Sheet.Title>{m.accounts_details()}</Sheet.Title>
			<Sheet.Description>
				{m.accounts_details_description()}
			</Sheet.Description>
		</Sheet.Header>
		{#if editingAccount}
			<form
				class="flex min-h-0 flex-1 flex-col"
				onsubmit={(e) => {
					e.preventDefault();
					updateAccountSlug();
				}}
			>
				<div
					class="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5"
					data-testid="account-settings-scroll"
				>
					<div
						class="flex flex-col items-stretch gap-3 rounded-lg border bg-muted/20 p-3 sm:flex-row sm:items-center"
					>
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
								class="min-h-11 shrink-0 sm:min-h-9"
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
					<div class="space-y-2">
						<Label for="account-alias">{m.accounts_internal_label()}</Label>
						<Input
							id="account-alias"
							class="min-h-11"
							maxlength={100}
							bind:value={editAccountAlias}
						/>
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
						<div class="rounded-lg border p-3 text-sm text-muted-foreground">
							{m.common_loading()}
						</div>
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
									onToggle={(feature, checked) => {
										editFeatureSelections = {
											...editFeatureSelections,
											[feature]: checked
										};
									}}
								/>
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

					<Disclosure summary={m.accounts_developer_shortcut()} boxed class="bg-muted/10">
						<div class="space-y-3 border-t px-3 py-3">
							<p class="text-xs leading-5 text-muted-foreground">
								{m.accounts_shortcut_example()}
								<code class="rounded bg-muted px-1 py-0.5 break-all"
									>openpost post create --accounts {editAccountSlug || 'main-x'}</code
								>.
							</p>
							<div class="space-y-2">
								<Label for="account-slug">{m.accounts_shortcut()}</Label>
								<Input
									id="account-slug"
									class="min-h-11 sm:min-h-9"
									bind:value={editAccountSlug}
									placeholder="main-x"
									pattern={accountSlugPattern}
									required
								/>
								<p class="text-xs text-muted-foreground">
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
				</div>
				<Sheet.Footer
					class="shrink-0 border-t bg-background px-4 py-3 sm:flex-row sm:justify-end sm:px-5"
					data-testid="account-settings-footer"
				>
					<Sheet.Close>
						{#snippet child({ props })}
							<Button {...props} class="min-h-11 sm:min-h-9" variant="outline" type="button">
								{m.common_cancel()}
							</Button>
						{/snippet}
					</Sheet.Close>
					<Button
						class="min-h-11 sm:min-h-9"
						type="submit"
						disabled={editAccountLoading || accountMetadataRefreshing || !editAccountSlug.trim()}
					>
						{editAccountLoading ? m.common_saving() : m.accounts_save_details()}
					</Button>
				</Sheet.Footer>
			</form>
		{/if}
	</Sheet.Content>
</Sheet.Root>
