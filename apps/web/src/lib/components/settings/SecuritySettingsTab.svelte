<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import { UserFacingError, toUserMessage } from '#lib/errors.ts';
	import { goto } from '$app/navigation';
	import { onDestroy, tick } from 'svelte';
	import { get } from 'svelte/store';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { client } from '#lib/api/client.ts';
	import {
		authQueryKeys,
		authSessionsQueryOptions,
		emailChangeStatusQueryOptions,
		isOrganizationAuditQueryKey,
		linkableOIDCProvidersQueryOptions,
		OpenPostQueryError,
		organizationQueryKeys,
		oidcIdentitiesQueryOptions,
		securityStatusQueryOptions
	} from '@openpost/query-catalog';
	import { authQueryAPI, invalidateEmailChangeDependencies } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { createPasskeyCredential } from '#lib/auth/webauthn.ts';
	import { acquireReauthGrant, startOIDCIdentityLink } from '#lib/auth/reauth.ts';
	import { copyAuthenticatorSetupKey, isAuthenticatorCodeReady } from '#lib/authenticator-setup.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import AccountDataCard from '#lib/components/account-data-card.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import {
		activeReauthProviderID,
		type AuthSessionSummary,
		type EmailChangeSummary,
		type OIDCIdentitySummary,
		type OIDCProviderSummary,
		type SecurityStatus
	} from '#lib/settings/settings-data.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	type RecoveryCodeFlow = 'setup' | 'regenerate';
	type SecurityDestructiveAction =
		| { kind: 'session'; session: AuthSessionSummary }
		| { kind: 'identity'; identity: OIDCIdentitySummary }
		| { kind: 'totp' };

	const actionClass = 'min-h-11 max-w-full py-1.5 md:min-h-[var(--theme-control-height)]';
	const compactActionClass =
		'min-h-11 max-w-full py-1 md:min-h-[var(--theme-compact-control-height)]';

	const authState = $derived($auth);
	const profileEmail = $derived(authState.user?.email ?? '');
	const unsavedChanges = getOptionalUnsavedChanges();
	let loadingSecurity = $state(true);
	let securityBusy = $state(false);
	let securityError = $state('');
	let authSessions = $state.raw<AuthSessionSummary[]>([]);
	let authSessionsReady = $state(false);
	let authSessionsLoading = $state(true);
	let authSessionsError = $state('');
	let authSessionsRequestSequence = 0;
	let authSessionBusyID = $state('');
	let totpCurrentPassword = $state('');
	let passkeyCurrentPassword = $state('');
	let totpSetupChallengeId = $state('');
	let totpManualEntryKey = $state('');
	let totpQRCodeDataURL = $state('');
	let totpCode = $state('');
	let totpSetupError = $state('');
	let totpSetupKeyCopyState = $state<'idle' | 'copied' | 'failed'>('idle');
	let recoveryCodeFlow = $state<RecoveryCodeFlow | null>(null);
	let recoveryCodeChallengeId = $state('');
	let recoveryCodes = $state.raw<string[]>([]);
	let recoveryCodesSaved = $state(false);
	let recoveryCodesRemaining = $state<number | null>(null);
	let newPasskeyName = $state('');
	let securityStatus = $state<SecurityStatus | null>(null);
	let securityStatusReady = $state(false);
	let linkedIdentities = $state.raw<OIDCIdentitySummary[]>([]);
	let linkedIdentitiesReady = $state(false);
	let linkableProviders = $state.raw<OIDCProviderSummary[]>([]);
	let linkableProvidersReady = $state(false);
	let identityPassword = $state('');
	let identityBusy = $state('');
	let emailChangePending = $state.raw<EmailChangeSummary | null>(null);
	let emailChangeReady = $state(false);
	let emailChangeNewEmail = $state('');
	let emailChangeCode = $state('');
	let emailChangePassword = $state('');
	let emailChangeBusy = $state(false);
	let emailChangeError = $state('');
	let emailFormOpen = $state(false);
	let identityFormOpen = $state(false);
	let passkeyFormOpen = $state(false);
	let passkeyRemoval = $state<{ id: string; password: string } | null>(null);
	let passkeyError = $state('');
	let loadedSecurityUserID = '';
	let securityRequestSequence = 0;
	let destructiveDialogOpen = $state(false);
	let destructiveAction = $state.raw<SecurityDestructiveAction | null>(null);
	let securityMutationGeneration = 0;
	let activeSecurityUserID = '';

	interface SecurityMutationContext {
		userID: string;
		generation: number;
		identity: AuthIdentityToken;
	}

	const passkeyCount = $derived((securityStatus?.passkeys ?? []).length);
	const securityDataReady = $derived(
		securityStatusReady && linkedIdentitiesReady && linkableProvidersReady && emailChangeReady
	);
	const reportSecurityInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.security
	);
	const reportAuthSessionsInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.authSessions
	);
	$effect(() => reportSecurityInitialLoad(loadingSecurity && !securityDataReady));
	$effect(() => reportAuthSessionsInitialLoad(authSessionsLoading && !authSessionsReady));
	const passwordReauthUsable = $derived(securityStatus?.user.password_usable ?? false);
	const reauthProviderID = $derived(activeReauthProviderID(linkedIdentities));
	const unlinkedProviders = $derived(
		linkableProviders.filter(
			(provider) => !linkedIdentities.some((identity) => identity.provider_id === provider.id)
		)
	);
	const hasStepUpMethod = $derived(
		passwordReauthUsable || passkeyCount > 0 || Boolean(reauthProviderID)
	);
	const hasIdentities = $derived(linkedIdentities.length > 0 || unlinkedProviders.length > 0);
	const totpActionDisabled = $derived(
		securityBusy || (passwordReauthUsable ? !totpCurrentPassword : !hasStepUpMethod)
	);
	const securityDraftDirty = $derived(Boolean(identityPassword || otherSecurityDraftDirty()));
	const securityDraftMessage = $derived(
		recoveryCodes.length > 0
			? m.settings_recovery_codes_unsaved_changes()
			: m.settings_unsaved_changes()
	);

	function notify(message: string, tone: 'success' | 'error' = 'success') {
		showToast(message, tone);
	}

	function beginSecurityMutation(): SecurityMutationContext | null {
		const userID = authState.user?.id ?? '';
		const identity = auth.captureIdentity();
		if (!userID || userID !== activeSecurityUserID || !identity) return null;
		return { userID, generation: securityMutationGeneration, identity };
	}

	function securityMutationIsCurrent(context: SecurityMutationContext) {
		return (
			context.generation === securityMutationGeneration &&
			auth.isIdentityCurrent(context.identity) &&
			authState.user?.id === context.userID &&
			activeSecurityUserID === context.userID
		);
	}

	function securityActorIsCurrent(context: SecurityMutationContext) {
		return auth.isIdentityCurrent(context.identity);
	}

	async function invalidateSecurityAuditCaches(context: SecurityMutationContext) {
		if (!securityActorIsCurrent(context)) return;
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
			}),
			queryClient.invalidateQueries({
				predicate: (query) => isOrganizationAuditQueryKey(query.queryKey)
			})
		]);
	}

	async function refreshIdentityBootstrap(context: SecurityMutationContext) {
		if (!securityActorIsCurrent(context)) return '';
		try {
			const preferredWorkspaceID = workspaceCtx.currentWorkspace?.id;
			const projection = auth.captureUserProjection(context.userID);
			if (!projection) return '';
			const bootstrap = await workspaceCtx.loadWorkspaces(preferredWorkspaceID);
			if (!securityActorIsCurrent(context)) return '';
			if (!auth.projectBootstrap(bootstrap, projection)) return '';
			return '';
		} catch (cause) {
			return toUserMessage(cause, m.settings_action_failed());
		}
	}

	function isAuthorizationLoss(cause: unknown) {
		return cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403);
	}

	function resetActorScopedSecurityState() {
		securityMutationGeneration += 1;
		securityBusy = false;
		securityError = '';
		authSessionBusyID = '';
		totpCurrentPassword = '';
		passkeyCurrentPassword = '';
		totpSetupChallengeId = '';
		totpManualEntryKey = '';
		totpQRCodeDataURL = '';
		totpCode = '';
		totpSetupError = '';
		totpSetupKeyCopyState = 'idle';
		recoveryCodeFlow = null;
		recoveryCodeChallengeId = '';
		recoveryCodes = [];
		recoveryCodesSaved = false;
		recoveryCodesRemaining = null;
		newPasskeyName = '';
		identityPassword = '';
		identityBusy = '';
		emailChangeNewEmail = '';
		emailChangeCode = '';
		emailChangePassword = '';
		emailChangeBusy = false;
		emailChangeError = '';
		emailFormOpen = false;
		identityFormOpen = false;
		passkeyFormOpen = false;
		passkeyRemoval = null;
		passkeyError = '';
		destructiveDialogOpen = false;
		destructiveAction = null;
	}

	onDestroy(() => {
		securityMutationGeneration += 1;
	});

	function requestSecurityAction(action: SecurityDestructiveAction) {
		destructiveAction = action;
		destructiveDialogOpen = true;
	}

	function destructiveActionTitle() {
		if (destructiveAction?.kind === 'session') return m.settings_sign_out_session_title();
		if (destructiveAction?.kind === 'identity') return m.settings_unlink_identity_title();
		return m.settings_disable_authenticator_title();
	}

	function destructiveActionDescription() {
		if (destructiveAction?.kind === 'session') {
			return destructiveAction.session.current
				? m.settings_sign_out_session_body()
				: m.settings_revoke_session_body();
		}
		if (destructiveAction?.kind === 'identity') return m.settings_unlink_identity_body();
		return m.settings_disable_authenticator_body();
	}

	function destructiveActionConfirmLabel() {
		if (destructiveAction?.kind === 'session' && destructiveAction.session.current) {
			return m.common_sign_out();
		}
		if (destructiveAction?.kind === 'identity') return m.settings_unlink_identity();
		if (destructiveAction?.kind === 'totp') return m.settings_disable_authenticator();
		return m.settings_revoke();
	}

	async function confirmDestructiveAction(): Promise<DestructiveActionOutcome> {
		const action = destructiveAction;
		if (!action) return { ok: false };
		if (action.kind === 'session') {
			const ok = await revokeAuthSession(action.session);
			const message = ok ? undefined : authSessionsError;
			if (!ok) authSessionsError = '';
			return { ok, message };
		}
		if (action.kind === 'identity') {
			const ok = await unlinkIdentity(action.identity.id);
			const message = ok ? undefined : securityError;
			if (!ok) securityError = '';
			return { ok, message };
		}
		const ok = await disableTOTP();
		const message = ok ? undefined : securityError;
		if (!ok) securityError = '';
		return { ok, message };
	}

	function securityMethodLabel(method: string) {
		if (method === 'password') return m.settings_security_method_password();
		if (method === 'totp') return m.settings_security_method_authenticator();
		if (method === 'passkey' || method === 'passkeys') {
			return m.settings_security_method_passkey();
		}
		return method;
	}

	function recoveryCodesRemainingLabel(count: number) {
		return count === 1
			? m.settings_recovery_codes_remaining_one()
			: m.settings_recovery_codes_remaining({ count });
	}

	async function loadSecurityStatus(loadOptions: { refresh?: boolean } = {}) {
		const userID = authState.user?.id ?? '';
		if (!userID) return;
		const requestSequence = ++securityRequestSequence;
		const isCurrentRequest = () =>
			requestSequence === securityRequestSequence && authState.user?.id === userID;
		const securityOptions = securityStatusQueryOptions(authQueryAPI);
		const identitiesOptions = oidcIdentitiesQueryOptions(authQueryAPI);
		const providersOptions = linkableOIDCProvidersQueryOptions(authQueryAPI);
		const emailChangeOptions = emailChangeStatusQueryOptions(authQueryAPI);
		const cachedSecurity = queryClient.getQueryData<SecurityStatus>(securityOptions.queryKey);
		const cachedIdentities = queryClient.getQueryData<OIDCIdentitySummary[]>(
			identitiesOptions.queryKey
		);
		const cachedProviders = queryClient.getQueryData<OIDCProviderSummary[]>(
			providersOptions.queryKey
		);
		const cachedEmailChange = queryClient.getQueryData<{
			pending?: EmailChangeSummary | null;
		}>(emailChangeOptions.queryKey);
		securityStatusReady = cachedSecurity !== undefined;
		linkedIdentitiesReady = cachedIdentities !== undefined;
		linkableProvidersReady = cachedProviders !== undefined;
		emailChangeReady = cachedEmailChange !== undefined;
		if (cachedSecurity !== undefined) securityStatus = cachedSecurity;
		if (cachedIdentities !== undefined) linkedIdentities = cachedIdentities;
		if (cachedProviders !== undefined) linkableProviders = cachedProviders;
		if (cachedEmailChange !== undefined) emailChangePending = cachedEmailChange.pending ?? null;
		loadingSecurity = !securityDataReady;
		securityError = '';
		try {
			if (loadOptions.refresh) {
				await Promise.all(
					[securityOptions, identitiesOptions, providersOptions, emailChangeOptions].map(
						(options) => queryClient.invalidateQueries({ queryKey: options.queryKey })
					)
				);
			}
			const results = await Promise.allSettled([
				queryClient.fetchQuery(securityOptions),
				queryClient.fetchQuery(identitiesOptions),
				queryClient.fetchQuery(providersOptions),
				queryClient.fetchQuery(emailChangeOptions)
			]);
			if (!isCurrentRequest()) return;
			const [security, identities, providers, emailChange] = results;
			if (security.status === 'fulfilled') {
				securityStatus = security.value;
				securityStatusReady = true;
			}
			if (identities.status === 'fulfilled') {
				linkedIdentities = identities.value;
				linkedIdentitiesReady = true;
			}
			if (providers.status === 'fulfilled') {
				linkableProviders = providers.value;
				linkableProvidersReady = true;
			}
			if (emailChange.status === 'fulfilled') {
				emailChangePending = emailChange.value.pending ?? null;
				emailChangeReady = true;
			}
			if (security.status === 'rejected' && isAuthorizationLoss(security.reason)) {
				securityStatus = null;
				securityStatusReady = false;
				queryClient.removeQueries({
					queryKey: securityOptions.queryKey,
					exact: true
				});
			}
			if (identities.status === 'rejected' && isAuthorizationLoss(identities.reason)) {
				linkedIdentities = [];
				linkedIdentitiesReady = false;
				queryClient.removeQueries({
					queryKey: identitiesOptions.queryKey,
					exact: true
				});
			}
			if (providers.status === 'rejected' && isAuthorizationLoss(providers.reason)) {
				linkableProviders = [];
				linkableProvidersReady = false;
				queryClient.removeQueries({
					queryKey: providersOptions.queryKey,
					exact: true
				});
			}
			if (emailChange.status === 'rejected' && isAuthorizationLoss(emailChange.reason)) {
				emailChangePending = null;
				emailChangeReady = false;
				queryClient.removeQueries({
					queryKey: emailChangeOptions.queryKey,
					exact: true
				});
			}
			const failure = results.find((result) => result.status === 'rejected');
			if (failure?.status === 'rejected') {
				securityError = toUserMessage(failure.reason, m.settings_action_failed());
			}
		} finally {
			if (isCurrentRequest()) loadingSecurity = false;
		}
	}

	async function beginEmailChange() {
		if (!emailChangeNewEmail.trim()) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const newEmail = emailChangeNewEmail.trim();
		const reauthOptions = {
			password: passwordReauthUsable ? emailChangePassword : '',
			providerID: reauthProviderID,
			hasPasskey: passkeyCount > 0,
			isCurrent: () => securityMutationIsCurrent(context)
		};
		emailChangeBusy = true;
		emailChangeError = '';
		try {
			const grant = await acquireReauthGrant('identity.email.change', reauthOptions);
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const result = await client.POST('/auth/email-change', {
				body: { new_email: newEmail, reauth_grant: grant }
			});
			if (result.error || !result.data) {
				if (result.response.status === 409)
					throw new UserFacingError(m.settings_email_change_conflict());
				if (result.response.status === 503) {
					throw new UserFacingError(m.settings_email_change_delivery_failed());
				}
				throw new Error(result.error?.detail || m.settings_email_change_failed());
			}
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.emailChange(), {
				pending: result.data
			});
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			emailChangePending = result.data;
			emailFormOpen = false;
			void focusRevealed('email-change-code');
			emailChangeNewEmail = '';
			emailChangePassword = '';
			notify(m.settings_email_change_sent());
		} catch (error) {
			if (securityMutationIsCurrent(context)) {
				emailChangeError = toUserMessage(error, m.settings_email_change_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) emailChangeBusy = false;
		}
	}

	async function resendEmailChange() {
		if (!emailChangePending) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const pendingID = emailChangePending.id;
		emailChangeBusy = true;
		emailChangeError = '';
		try {
			const { data, error } = await client.POST('/auth/email-change/{id}/resend', {
				params: { path: { id: pendingID } }
			});
			if (error || !data) throw new Error(m.settings_email_change_failed(), { cause: error });
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.emailChange(), { pending: data });
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			emailChangePending = data;
			notify(m.settings_email_change_sent());
		} catch (error) {
			if (securityMutationIsCurrent(context)) {
				emailChangeError = toUserMessage(error, m.settings_email_change_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) emailChangeBusy = false;
		}
	}

	async function confirmEmailChange() {
		if (!emailChangePending || emailChangeCode.length !== 6) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const pendingID = emailChangePending.id;
		const code = emailChangeCode;
		emailChangeBusy = true;
		emailChangeError = '';
		try {
			const { data, error } = await client.POST('/auth/email-change/{id}/confirm', {
				params: { path: { id: pendingID } },
				body: { code }
			});
			if (error || !data) throw new Error(m.settings_email_change_failed(), { cause: error });
			if (!securityActorIsCurrent(context)) return;
			const currentUser = get(auth).user;
			if (currentUser?.id !== context.userID) return;
			auth.setUser({ ...currentUser, email: data.email });
			queryClient.setQueryData(authQueryKeys.emailChange(), {
				pending: undefined
			});
			queryClient.setQueryData<SecurityStatus>(authQueryKeys.security(), (current) =>
				current ? { ...current, user: { ...current.user, email: data.email } } : current
			);
			const workspaceIDs = workspaceCtx.workspaces.map((workspace) => workspace.id);
			const organizationIDs = workspaceCtx.workspaces.map((workspace) => workspace.organization_id);
			await Promise.all([
				invalidateEmailChangeDependencies(queryClient, {
					workspaceIDs,
					organizationIDs
				}),
				invalidateSecurityAuditCaches(context)
			]);
			if (!securityMutationIsCurrent(context)) return;
			emailChangePending = null;
			emailChangeCode = '';
			securityStatus = securityStatus
				? {
						...securityStatus,
						user: { ...securityStatus.user, email: data.email }
					}
				: securityStatus;
			if (securityStatus) {
				queryClient.setQueryData(authQueryKeys.security(), securityStatus);
			}
			notify(
				data.revoked_sessions === 1
					? m.settings_email_change_completed_one()
					: m.settings_email_change_completed({ count: data.revoked_sessions })
			);
			await loadAuthSessions();
		} catch (error) {
			if (securityMutationIsCurrent(context)) {
				emailChangeError = toUserMessage(error, m.settings_email_change_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) emailChangeBusy = false;
		}
	}

	async function cancelEmailChange() {
		if (!emailChangePending) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const pendingID = emailChangePending.id;
		emailChangeBusy = true;
		emailChangeError = '';
		try {
			const { error } = await client.DELETE('/auth/email-change/{id}', {
				params: { path: { id: pendingID } }
			});
			if (error) throw new Error(m.settings_email_change_failed(), { cause: error });
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.emailChange(), {
				pending: undefined
			});
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			emailChangePending = null;
			emailChangeCode = '';
			notify(m.settings_email_change_canceled());
		} catch (error) {
			if (securityMutationIsCurrent(context)) {
				emailChangeError = toUserMessage(error, m.settings_email_change_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) emailChangeBusy = false;
		}
	}

	async function linkIdentity(providerID: string) {
		const context = beginSecurityMutation();
		if (!context) return;
		const reauthOptions = {
			password: passwordReauthUsable ? identityPassword : '',
			providerID: reauthProviderID,
			hasPasskey: passkeyCount > 0,
			isCurrent: () => securityMutationIsCurrent(context)
		};
		identityBusy = `link-${providerID}`;
		securityError = '';
		try {
			const grant = await acquireReauthGrant('identity.link', reauthOptions);
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			await startOIDCIdentityLink(providerID, grant, () => securityMutationIsCurrent(context));
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) identityBusy = '';
		}
	}

	async function unlinkIdentity(identityID: string) {
		const context = beginSecurityMutation();
		if (!context) return false;
		const reauthOptions = {
			password: passwordReauthUsable ? identityPassword : '',
			providerID: reauthProviderID,
			hasPasskey: passkeyCount > 0,
			isCurrent: () => securityMutationIsCurrent(context)
		};
		identityBusy = `unlink-${identityID}`;
		securityError = '';
		try {
			const grant = await acquireReauthGrant('identity.unlink', reauthOptions);
			if (grant === null) return false;
			if (!securityMutationIsCurrent(context)) return false;
			const result = await client.DELETE('/auth/oidc/identities/{identity_id}', {
				params: { path: { identity_id: identityID } },
				body: { reauth_grant: grant }
			});
			if (result.error) {
				if (result.response.status === 400) {
					throw new UserFacingError(m.settings_identity_final_credential());
				}
				throw new Error(result.error.detail || m.settings_identity_unlink_failed());
			}
			if (!securityActorIsCurrent(context)) return false;
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: authQueryKeys.security() }),
				queryClient.invalidateQueries({
					queryKey: authQueryKeys.oidcIdentities()
				}),
				queryClient.invalidateQueries({
					queryKey: authQueryKeys.linkableOIDCProviders()
				}),
				invalidateSecurityAuditCaches(context)
			]);
			const bootstrapError = await refreshIdentityBootstrap(context);
			if (!securityMutationIsCurrent(context)) return false;
			identityPassword = '';
			await loadSecurityStatus();
			if (!securityMutationIsCurrent(context)) return false;
			notify(m.settings_identity_unlinked());
			if (bootstrapError) securityError = bootstrapError;
			return true;
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_identity_unlink_failed());
			}
			return false;
		} finally {
			if (securityMutationIsCurrent(context)) identityBusy = '';
		}
	}

	async function loadAuthSessions(loadOptions: { refresh?: boolean } = {}) {
		const userID = authState.user?.id ?? '';
		if (!userID) return;
		const requestSequence = ++authSessionsRequestSequence;
		const isCurrentRequest = () =>
			requestSequence === authSessionsRequestSequence && authState.user?.id === userID;
		const options = authSessionsQueryOptions(authQueryAPI);
		const cachedSessions = queryClient.getQueryData<AuthSessionSummary[]>(options.queryKey);
		if (cachedSessions !== undefined) {
			authSessions = cachedSessions;
			authSessionsReady = true;
		}
		authSessionsLoading = !authSessionsReady;
		authSessionsError = '';
		try {
			if (loadOptions.refresh) {
				await queryClient.invalidateQueries({ queryKey: options.queryKey });
			}
			const data = await queryClient.fetchQuery(options);
			if (!isCurrentRequest()) return;
			authSessions = data;
			authSessionsReady = true;
		} catch (e) {
			if (!isCurrentRequest()) return;
			if (isAuthorizationLoss(e)) {
				authSessions = [];
				authSessionsReady = false;
				queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
			}
			authSessionsError = toUserMessage(e, m.settings_action_failed());
		} finally {
			if (isCurrentRequest()) authSessionsLoading = false;
		}
	}

	async function refreshPasswordState() {
		await Promise.all([loadSecurityStatus(), loadAuthSessions()]);
	}

	async function revokeAuthSession(session: AuthSessionSummary) {
		const context = beginSecurityMutation();
		if (!context) return false;
		authSessionBusyID = session.id;
		authSessionsError = '';
		try {
			const { data, error: err } = await client.DELETE('/auth/sessions/{session_id}', {
				params: { path: { session_id: session.id } }
			});
			if (err) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return false;
			await invalidateSecurityAuditCaches(context);
			if (!securityActorIsCurrent(context)) return false;
			if (data?.revoked_current || session.current) {
				const shouldNavigate = securityMutationIsCurrent(context);
				const route = shouldNavigate ? `${window.location.pathname}${window.location.search}` : '';
				auth.clearLocal();
				if (
					shouldNavigate &&
					!get(auth).user &&
					`${window.location.pathname}${window.location.search}` === route
				) {
					await goto(resolveAppPath('/login'));
				}
				return false;
			}
			await queryClient.invalidateQueries({
				queryKey: authQueryKeys.sessions()
			});
			if (!securityMutationIsCurrent(context)) return false;
			await loadAuthSessions();
			if (!securityMutationIsCurrent(context)) return false;
			notify(m.settings_session_revoked());
			return true;
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				authSessionsError = toUserMessage(e, m.settings_action_failed());
			}
			return false;
		} finally {
			if (securityMutationIsCurrent(context)) authSessionBusyID = '';
		}
	}

	async function startTOTPSetup() {
		const context = beginSecurityMutation();
		if (!context) return;
		const currentPassword = totpCurrentPassword;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		securityError = '';
		totpSetupError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.totp.setup', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const { data, error: err } = await client.POST('/auth/security/totp/setup', {
				body: {
					current_password: currentPassword,
					reauth_grant: grant || undefined
				}
			});
			if (err || !data) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return;
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			clearRecoveryCodeStage();
			totpSetupChallengeId = data.challenge_id;
			totpManualEntryKey = data.manual_entry_key;
			totpQRCodeDataURL = data.qr_code_data_url;
			totpCode = '';
			totpSetupKeyCopyState = 'idle';
			totpCurrentPassword = '';
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				totpSetupError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function confirmTOTPSetup() {
		if (!totpSetupChallengeId) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const challengeID = totpSetupChallengeId;
		const code = totpCode;
		securityBusy = true;
		securityError = '';
		totpSetupError = '';
		try {
			const { data, error: err } = await client.POST('/auth/security/totp/confirm', {
				body: {
					challenge_id: challengeID,
					code
				}
			});
			if (err || !data?.recovery_codes?.length) {
				throw new Error(m.settings_action_failed(), { cause: err });
			}
			if (!securityActorIsCurrent(context)) return;
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			recoveryCodeFlow = 'setup';
			recoveryCodeChallengeId = data.challenge_id;
			recoveryCodes = data.recovery_codes;
			recoveryCodesSaved = false;
			totpSetupChallengeId = data.challenge_id;
			totpManualEntryKey = '';
			totpQRCodeDataURL = '';
			totpCode = '';
			totpSetupKeyCopyState = 'idle';
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				totpSetupError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	function clearRecoveryCodeStage() {
		recoveryCodeFlow = null;
		recoveryCodeChallengeId = '';
		recoveryCodes = [];
		recoveryCodesSaved = false;
	}

	function clearTOTPSetupStage() {
		totpSetupChallengeId = '';
		totpManualEntryKey = '';
		totpQRCodeDataURL = '';
		totpCode = '';
		totpSetupError = '';
		totpSetupKeyCopyState = 'idle';
	}

	async function copyTOTPSetupKey() {
		const copied = await copyAuthenticatorSetupKey(totpManualEntryKey, writeClipboardText);
		totpSetupKeyCopyState = copied ? 'copied' : 'failed';
	}

	function cancelTOTPSetup() {
		clearRecoveryCodeStage();
		clearTOTPSetupStage();
		notify(m.settings_recovery_codes_setup_discarded());
	}

	function discardRecoveryCodeStage() {
		const discardedSetup = recoveryCodeFlow === 'setup';
		clearRecoveryCodeStage();
		if (discardedSetup) {
			clearTOTPSetupStage();
		}
		notify(
			discardedSetup
				? m.settings_recovery_codes_setup_discarded()
				: m.settings_recovery_codes_regeneration_discarded()
		);
	}

	function recoveryCodesText() {
		return [
			m.settings_recovery_codes_file_title(),
			m.settings_recovery_codes_file_warning(),
			'',
			...recoveryCodes,
			''
		].join('\n');
	}

	async function copyRecoveryCodes() {
		const context = beginSecurityMutation();
		const text = recoveryCodesText();
		if (!context || recoveryCodes.length === 0) return;
		securityError = '';
		try {
			await writeClipboardText(text);
			if (!securityMutationIsCurrent(context) || recoveryCodesText() !== text) return;
			notify(m.settings_recovery_codes_copied());
		} catch {
			if (!securityMutationIsCurrent(context) || recoveryCodesText() !== text) return;
			securityError = m.settings_recovery_codes_copy_failed();
		}
	}

	function downloadRecoveryCodes() {
		securityError = '';
		try {
			const blob = new Blob([recoveryCodesText()], {
				type: 'text/plain;charset=utf-8'
			});
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = 'openpost-recovery-codes.txt';
			document.body.append(anchor);
			anchor.click();
			anchor.remove();
			setTimeout(() => URL.revokeObjectURL(url), 0);
			notify(m.settings_recovery_codes_downloaded());
		} catch {
			securityError = m.settings_recovery_codes_download_failed();
		}
	}

	async function activateRecoveryCodes() {
		if (!recoveryCodeChallengeId || !recoveryCodeFlow || !recoveryCodesSaved) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const challengeID = recoveryCodeChallengeId;
		const flow = recoveryCodeFlow;
		securityBusy = true;
		securityError = '';
		try {
			const result =
				flow === 'setup'
					? await client.POST('/auth/security/totp/enable', {
							body: {
								challenge_id: challengeID,
								recovery_codes_saved: true
							}
						})
					: await client.POST('/auth/security/totp/recovery-codes/activate', {
							body: {
								challenge_id: challengeID,
								recovery_codes_saved: true
							}
						});
			if (result.error || !result.data) {
				throw new Error(result.error?.detail || m.settings_action_failed());
			}
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.security(), result.data);
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			securityStatus = result.data;
			clearRecoveryCodeStage();
			clearTOTPSetupStage();
			recoveryCodesRemaining = null;
			notify(
				flow === 'setup'
					? m.settings_authenticator_enabled_notice()
					: m.settings_recovery_codes_replaced()
			);
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function checkRecoveryCodeStatus() {
		const context = beginSecurityMutation();
		if (!context) return;
		const currentPassword = totpCurrentPassword;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		securityError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.totp.recovery.inspect', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const { data, error: err } = await client.POST('/auth/security/totp/recovery-codes/status', {
				body: {
					current_password: currentPassword,
					reauth_grant: grant || undefined
				}
			});
			if (err || !data) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return;
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			recoveryCodesRemaining = data.remaining;
			totpCurrentPassword = '';
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function regenerateRecoveryCodes() {
		const context = beginSecurityMutation();
		if (!context) return;
		const currentPassword = totpCurrentPassword;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		securityError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.totp.recovery.regenerate', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const { data, error: err } = await client.POST(
				'/auth/security/totp/recovery-codes/regenerate',
				{
					body: {
						current_password: currentPassword,
						reauth_grant: grant || undefined
					}
				}
			);
			if (err || !data?.recovery_codes?.length) {
				throw new Error(m.settings_action_failed(), { cause: err });
			}
			if (!securityActorIsCurrent(context)) return;
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			recoveryCodeFlow = 'regenerate';
			recoveryCodeChallengeId = data.challenge_id;
			recoveryCodes = data.recovery_codes;
			recoveryCodesSaved = false;
			recoveryCodesRemaining = null;
			totpCurrentPassword = '';
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function disableTOTP() {
		const context = beginSecurityMutation();
		if (!context) return false;
		const currentPassword = totpCurrentPassword;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		securityError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.totp.disable', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return false;
			if (!securityMutationIsCurrent(context)) return false;
			const { data, error: err } = await client.POST('/auth/security/totp/disable', {
				body: {
					current_password: currentPassword,
					reauth_grant: grant || undefined
				}
			});
			if (err || !data) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return false;
			queryClient.setQueryData(authQueryKeys.security(), data);
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return false;
			securityStatus = data;
			totpCurrentPassword = '';
			recoveryCodesRemaining = null;
			clearRecoveryCodeStage();
			notify(m.settings_authenticator_disabled_notice());
			return true;
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				securityError = toUserMessage(e, m.settings_action_failed());
			}
			return false;
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function addPasskey() {
		const context = beginSecurityMutation();
		if (!context) return;
		const currentPassword = passkeyCurrentPassword;
		const passkeyName = newPasskeyName;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		passkeyError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.passkey.add', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const { data: beginData, error: beginError } = await client.POST(
				'/auth/security/passkeys/begin',
				{
					body: {
						current_password: currentPassword,
						name: passkeyName,
						reauth_grant: grant || undefined
					}
				}
			);
			if (beginError || !beginData) {
				throw new Error(m.settings_action_failed(), { cause: beginError });
			}
			if (!securityMutationIsCurrent(context)) return;

			const credential = await createPasskeyCredential(beginData.options);
			if (!securityMutationIsCurrent(context)) return;
			const { data, error: err } = await client.POST('/auth/security/passkeys/finish', {
				body: {
					challenge_id: beginData.challenge_id,
					name: passkeyName,
					credential
				}
			});
			if (err || !data) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.security(), data);
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			securityStatus = data;
			closePasskeyForm();
			notify(m.settings_passkey_added());
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				passkeyError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	async function removePasskey(passkeyId: string) {
		if (passwordReauthUsable && passkeyRemoval?.id !== passkeyId) {
			passkeyRemoval = { id: passkeyId, password: '' };
			passkeyError = '';
			await focusRevealed('passkey-removal-password');
			return;
		}
		const currentPassword = passwordReauthUsable ? (passkeyRemoval?.password ?? '') : '';
		if (passwordReauthUsable && !currentPassword) return;
		const context = beginSecurityMutation();
		if (!context) return;
		const targetPasswordReauthUsable = passwordReauthUsable;
		const targetReauthProviderID = reauthProviderID;
		const targetHasPasskey = passkeyCount > 0;
		securityBusy = true;
		passkeyError = '';
		try {
			const grant = targetPasswordReauthUsable
				? ''
				: await acquireReauthGrant('security.passkey.remove', {
						providerID: targetReauthProviderID,
						hasPasskey: targetHasPasskey,
						isCurrent: () => securityMutationIsCurrent(context)
					});
			if (grant === null) return;
			if (!securityMutationIsCurrent(context)) return;
			const { data, error: err } = await client.POST(
				'/auth/security/passkeys/{passkey_id}/remove',
				{
					params: { path: { passkey_id: passkeyId } },
					body: {
						current_password: currentPassword,
						reauth_grant: grant || undefined
					}
				}
			);
			if (err || !data) throw new Error(m.settings_action_failed(), { cause: err });
			if (!securityActorIsCurrent(context)) return;
			queryClient.setQueryData(authQueryKeys.security(), data);
			await invalidateSecurityAuditCaches(context);
			if (!securityMutationIsCurrent(context)) return;
			securityStatus = data;
			passkeyRemoval = null;
			void focusRevealed(passkeyFormOpen ? 'passkey-name' : 'security-passkey-add');
			notify(m.settings_passkey_removed());
		} catch (e) {
			if (securityMutationIsCurrent(context)) {
				passkeyError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (securityMutationIsCurrent(context)) securityBusy = false;
		}
	}

	function otherSecurityDraftDirty() {
		return Boolean(
			totpCurrentPassword ||
			passkeyCurrentPassword ||
			passkeyRemoval?.password ||
			totpCode ||
			newPasskeyName ||
			emailChangeNewEmail ||
			emailChangeCode ||
			emailChangePassword ||
			totpSetupChallengeId ||
			recoveryCodeChallengeId ||
			recoveryCodes.length > 0
		);
	}

	function closeEmailForm() {
		emailFormOpen = false;
		void focusRevealed('security-email-edit');
		emailChangeNewEmail = '';
		emailChangePassword = '';
		emailChangeError = '';
	}

	async function focusRevealed(id: string) {
		await tick();
		if (id) document.getElementById(id)?.focus();
	}

	function closePasskeyForm() {
		passkeyError = '';
		passkeyFormOpen = false;
		void focusRevealed('security-passkey-add');
		passkeyCurrentPassword = '';
		newPasskeyName = '';
	}

	function formatDate(value: string): string {
		return new Intl.DateTimeFormat(getLocaleTag()).format(new Date(value));
	}

	function formatDateTime(value: string): string {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(new Date(value));
	}

	function formatSessionUserAgent(value: string): string {
		const trimmed = value.trim();
		if (!trimmed) return m.settings_unknown_browser();

		const browser = sessionBrowserName(trimmed);
		const device = sessionDeviceName(trimmed);
		return m.settings_browser_on_device({ browser, device });
	}

	function sessionBrowserName(userAgent: string): string {
		if (/Edg\//.test(userAgent)) return 'Edge';
		if (/OPR\//.test(userAgent) || /Opera\//.test(userAgent)) return 'Opera';
		if (/Firefox\//.test(userAgent)) return 'Firefox';
		if (/CriOS\//.test(userAgent)) return 'Chrome';
		if (/Chrome\//.test(userAgent) || /Chromium\//.test(userAgent)) return 'Chrome';
		if (/Safari\//.test(userAgent)) return 'Safari';
		return m.settings_browser();
	}

	function sessionDeviceName(userAgent: string): string {
		if (/iPad/.test(userAgent)) return 'iPad';
		if (/iPhone/.test(userAgent)) return 'iPhone';
		if (/Android/.test(userAgent))
			return /Mobile/.test(userAgent) ? m.settings_android_phone() : m.settings_android_tablet();
		if (/Macintosh|Mac OS X/.test(userAgent)) return 'Mac';
		if (/Windows NT/.test(userAgent)) return 'Windows';
		if (/Linux/.test(userAgent)) return 'Linux';
		return m.settings_device();
	}

	function formatSessionTime(value: string): string {
		if (!value || value.startsWith('0001-01-01')) return m.settings_never();
		return formatDateTime(value);
	}

	$effect(() => {
		const userID = authState.user?.id ?? '';
		if (userID !== activeSecurityUserID) {
			activeSecurityUserID = userID;
			resetActorScopedSecurityState();
			securityRequestSequence += 1;
			authSessionsRequestSequence += 1;
			securityStatus = null;
			securityStatusReady = false;
			linkedIdentities = [];
			linkedIdentitiesReady = false;
			linkableProviders = [];
			linkableProvidersReady = false;
			emailChangePending = null;
			emailChangeReady = false;
			authSessions = [];
			authSessionsReady = false;
			loadedSecurityUserID = '';
		}
		if (!authState.isAuthenticated || !userID) {
			loadingSecurity = false;
			authSessionsLoading = false;
			return;
		}
		if (loadedSecurityUserID === userID) return;
		securityRequestSequence += 1;
		authSessionsRequestSequence += 1;
		loadedSecurityUserID = userID;
		void loadSecurityStatus();
		void loadAuthSessions();
	});

	$effect(() => {
		unsavedChanges?.set(
			'security-settings',
			securityDraftDirty ||
				securityBusy ||
				emailChangeBusy ||
				Boolean(identityBusy || authSessionBusyID),
			securityDraftMessage
		);
		return () => unsavedChanges?.clear('security-settings');
	});
</script>

{#snippet recoveryCodePanel()}
	<div
		class="space-y-4"
		data-feedback-redact
		data-testid="recovery-code-panel"
		aria-labelledby="recovery-codes-title"
	>
		<div class="space-y-1">
			<h4 id="recovery-codes-title" class="text-base font-semibold">
				{recoveryCodeFlow === 'setup'
					? m.settings_recovery_codes_setup_title()
					: m.settings_recovery_codes_regenerate_title()}
			</h4>
			<p class="text-sm leading-6 text-muted-foreground">
				{m.settings_recovery_codes_once_body()}
			</p>
			{#if recoveryCodeFlow === 'regenerate'}
				<p class="text-sm leading-6 text-muted-foreground">
					{m.settings_recovery_codes_old_active_until_replace()}
				</p>
			{/if}
		</div>

		<InlineNotice tone="warning" message={m.settings_recovery_codes_warning()} />

		<ol
			class="grid gap-2 rounded-md border bg-background p-3 @lg:grid-cols-2"
			aria-label={m.settings_recovery_codes_list_label()}
			data-testid="recovery-code-list"
		>
			{#each recoveryCodes as code, index (code)}
				<li class="flex min-w-0 items-center gap-2 font-mono text-sm">
					<span class="w-5 shrink-0 text-end text-xs text-muted-foreground">{index + 1}.</span>
					<code class="break-all">{code}</code>
				</li>
			{/each}
		</ol>

		<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
			<Button
				type="button"
				variant="outline"
				multiline
				class={actionClass}
				onclick={() => void copyRecoveryCodes()}
				disabled={securityBusy}
			>
				<ThemeIcon role="copy" class="h-4 w-4" />
				{m.settings_copy_recovery_codes()}
			</Button>
			<Button
				type="button"
				variant="outline"
				multiline
				class={actionClass}
				onclick={downloadRecoveryCodes}
				disabled={securityBusy}
			>
				<ThemeIcon role="download" class="h-4 w-4" />
				{m.settings_download_recovery_codes()}
			</Button>
		</div>

		<div class="flex items-start gap-3">
			<Checkbox
				id="recovery-codes-saved"
				bind:checked={recoveryCodesSaved}
				aria-describedby="recovery-codes-saved-help"
			/>
			<div class="min-w-0 flex-1">
				<Label for="recovery-codes-saved" class="font-medium">
					{m.settings_recovery_codes_saved_acknowledgement()}
				</Label>
				<p id="recovery-codes-saved-help" class="mt-1 text-sm text-muted-foreground">
					{m.settings_recovery_codes_saved_help()}
				</p>
			</div>
		</div>

		<div
			class="flex flex-col-reverse gap-2 @lg:flex-row @lg:flex-wrap @lg:items-center @lg:justify-between"
		>
			<Button
				multiline
				class={actionClass}
				type="button"
				variant="ghost"
				onclick={discardRecoveryCodeStage}
				disabled={securityBusy}
			>
				{m.settings_discard_recovery_codes()}
			</Button>
			<Button
				multiline
				class={actionClass}
				type="button"
				onclick={() => void activateRecoveryCodes()}
				disabled={securityBusy || !recoveryCodesSaved}
			>
				{recoveryCodeFlow === 'setup'
					? m.settings_enable_authenticator()
					: m.settings_replace_recovery_codes()}
			</Button>
		</div>
	</div>
{/snippet}

{#if loadingSecurity && !securityDataReady}
	<PageLoading layout="grid" label={m.common_loading()} items={2} />
{:else if !securityDataReady || !securityStatus}
	<InlineNotice tone="error" message={securityError || m.settings_action_failed()}>
		{#snippet actions()}
			<Button
				variant="outline"
				size="sm"
				onclick={() => void loadSecurityStatus({ refresh: true })}
			>
				{m.common_retry()}
			</Button>
		{/snippet}
	</InlineNotice>
{:else}
	<div class="@container min-w-0 space-y-6 wrap-anywhere">
		{#if securityError}
			<InlineNotice tone="warning" message={securityError}>
				{#snippet actions()}
					<Button
						variant="outline"
						size="sm"
						onclick={() => void loadSecurityStatus({ refresh: true })}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		<section class="space-y-3" aria-labelledby="security-sign-in-title">
			<h3 id="security-sign-in-title" class="text-base font-semibold">
				{m.settings_security_sign_in()}
			</h3>
			<div class:divide-y={hasIdentities}>
				<div class:pb-4={hasIdentities} data-testid="email-change-card">
					<div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
						<div class="min-w-0 grow basis-36">
							<p id="security-email-title" class="text-sm font-medium">
								{m.settings_email_address()}
							</p>
							<p class="mt-0.5 text-sm text-muted-foreground" dir="auto">
								{securityStatus?.user.email ?? profileEmail}
							</p>
						</div>
						{#if !emailChangePending && !emailFormOpen}
							<Button
								type="button"
								variant="outline"
								size="sm"
								id="security-email-edit"
								aria-labelledby="security-email-edit security-email-title"
								onclick={() => {
									emailFormOpen = true;
									void focusRevealed('email-change-new');
								}}
							>
								{m.common_edit()}
							</Button>
						{/if}
					</div>

					{#if emailChangePending}
						<div id="security-email-form" class="mt-4 space-y-4">
							<InlineNotice
								tone="info"
								message={m.settings_email_change_pending({
									email: emailChangePending.new_email
								})}
							/>
							<div class="max-w-sm space-y-2">
								<Label for="email-change-code">{m.settings_email_change_code()}</Label>
								<Input
									id="email-change-code"
									bind:value={emailChangeCode}
									inputmode="numeric"
									pattern="[0-9]{6}"
									maxlength={6}
									autocomplete="one-time-code"
									aria-describedby="email-change-code-help"
								/>
								<p id="email-change-code-help" class="text-xs leading-5 text-muted-foreground">
									{m.settings_email_change_code_help()}
								</p>
							</div>
							<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
								<Button
									multiline
									class={actionClass}
									type="button"
									onclick={() => void confirmEmailChange()}
									disabled={emailChangeBusy || emailChangeCode.length !== 6}
								>
									{m.settings_confirm_email_change()}
								</Button>
								<Button
									multiline
									class={actionClass}
									type="button"
									variant="outline"
									onclick={() => void resendEmailChange()}
									disabled={emailChangeBusy}
								>
									{m.common_send_a_new_code()}
								</Button>
								<Button
									multiline
									class={actionClass}
									type="button"
									variant="ghost"
									onclick={() => void cancelEmailChange()}
									disabled={emailChangeBusy}
								>
									{m.settings_cancel_email_change()}
								</Button>
							</div>
						</div>
					{:else if emailFormOpen}
						<div id="security-email-form" class="mt-4 space-y-4">
							<div class="grid max-w-2xl gap-4 @lg:grid-cols-2">
								<div class="space-y-2">
									<Label for="email-change-new">{m.settings_new_email()}</Label>
									<Input
										id="email-change-new"
										type="email"
										bind:value={emailChangeNewEmail}
										autocomplete="email"
									/>
								</div>
								{#if passwordReauthUsable}
									<div class="space-y-2">
										<Label for="email-change-password">{m.settings_current_password()}</Label>
										<Input
											id="email-change-password"
											type="password"
											bind:value={emailChangePassword}
											autocomplete="current-password"
										/>
									</div>
								{:else}
									<p class="self-end text-sm text-muted-foreground">{m.settings_step_up_body()}</p>
								{/if}
							</div>
							<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
								<Button
									multiline
									class={actionClass}
									type="button"
									onclick={() => void beginEmailChange()}
									disabled={emailChangeBusy ||
										!emailChangeNewEmail.trim() ||
										(passwordReauthUsable ? !emailChangePassword : !hasStepUpMethod)}
								>
									{#if emailChangeBusy}<ProtectedIcon
											icon="loading"
											class="me-2 size-4 animate-spin motion-reduce:animate-none"
										/>{/if}
									{m.settings_start_email_change()}
								</Button>
								<Button
									type="button"
									variant="ghost"
									onclick={closeEmailForm}
									disabled={emailChangeBusy}
								>
									{m.common_cancel()}
								</Button>
							</div>
						</div>
					{/if}

					{#if emailChangeError}
						<InlineNotice tone="error" message={emailChangeError} class="mt-4" />
					{/if}
				</div>

				{#if hasIdentities}
					<div class="pt-4">
						<div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
							<div class="min-w-0 grow basis-36">
								<p id="security-identities-title" class="text-sm font-medium">
									{m.settings_linked_identities()}
								</p>
								<p class="mt-0.5 text-sm text-muted-foreground">
									{#if linkedIdentities.length}
										{linkedIdentities
											.map((identity) => identity.linked_name || identity.provider_name)
											.join(', ')}
									{:else}
										{m.settings_linked_identities_boundary()}
									{/if}
								</p>
							</div>
							{#if !identityFormOpen}
								<Button
									type="button"
									variant="outline"
									size="sm"
									id="security-identities-edit"
									aria-labelledby="security-identities-edit security-identities-title"
									onclick={() => {
										identityFormOpen = true;
										void focusRevealed(passwordReauthUsable ? 'identity-link-password' : '');
									}}
								>
									{m.common_edit()}
								</Button>
							{/if}
						</div>

						{#if identityFormOpen}
							<div id="security-identities-form" class="mt-4 space-y-4">
								{#if linkedIdentities.length}
									<p class="text-sm text-muted-foreground">
										{m.settings_linked_identities_boundary()}
									</p>
								{/if}
								{#if passwordReauthUsable}
									<div class="max-w-sm space-y-2">
										<Label for="identity-link-password">{m.settings_current_password()}</Label>
										<Input
											id="identity-link-password"
											type="password"
											bind:value={identityPassword}
											autocomplete="current-password"
										/>
									</div>
								{:else}
									<p class="text-sm text-muted-foreground">{m.settings_step_up_body()}</p>
								{/if}

								{#if linkedIdentities.length}
									<ul class="divide-y border-y">
										{#each linkedIdentities as identity (identity.id)}
											<li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
												<div class="min-w-0 grow basis-36">
													<p class="text-sm font-medium">
														{identity.linked_name || identity.provider_name}
													</p>
													<p class="text-xs text-muted-foreground" id={`linked-${identity.id}`}>
														{identity.provider_name} · {identity.linked_email ??
															securityStatus?.user.email}
													</p>
													<p class="mt-0.5 text-xs text-muted-foreground">
														{m.settings_identity_linked_on({
															date: formatDate(identity.created_at)
														})}
														{#if identity.last_login_at}
															· {m.settings_token_last_used({
																date: formatDateTime(identity.last_login_at)
															})}
														{/if}
													</p>
												</div>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													multiline
													class={`${compactActionClass} text-destructive hover:text-destructive`}
													disabled={Boolean(identityBusy) ||
														(passwordReauthUsable ? !identityPassword.trim() : !hasStepUpMethod)}
													aria-describedby={`linked-${identity.id}`}
													onclick={() => requestSecurityAction({ kind: 'identity', identity })}
												>
													{m.settings_unlink_identity()}
												</Button>
											</li>
										{/each}
									</ul>
								{/if}

								<div class="flex flex-wrap gap-2">
									{#each unlinkedProviders as provider (provider.id)}
										<Button
											type="button"
											variant="outline"
											disabled={Boolean(identityBusy) ||
												(passwordReauthUsable ? !identityPassword.trim() : !hasStepUpMethod)}
											multiline
											class="max-w-full py-2"
											onclick={() => void linkIdentity(provider.id)}
										>
											{m.settings_link_identity({ provider: provider.name })}
										</Button>
									{/each}
									<Button
										type="button"
										variant="ghost"
										onclick={() => {
											identityFormOpen = false;
											void focusRevealed('security-identities-edit');
											identityPassword = '';
										}}
										disabled={Boolean(identityBusy)}
									>
										{m.common_close()}
									</Button>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</section>

		<section class="space-y-1 border-t pt-6" aria-labelledby="security-two-step-title">
			<h3 id="security-two-step-title" class="text-base font-semibold">
				{m.settings_security_two_step()}
			</h3>
			<p class="text-sm text-muted-foreground" data-testid="security-summary">
				{securityStatus?.methods?.length
					? m.settings_security_lead_on({
							methods: (securityStatus.methods ?? []).map(securityMethodLabel).join(', ')
						})
					: m.settings_security_lead_off()}
			</p>

			<div class="divide-y">
				<div class="space-y-3 py-4" data-testid="authenticator-security-card">
					<div class="min-w-0">
						<h4 class="text-sm font-medium">{m.settings_authenticator()}</h4>
						{#if securityStatus?.totp_enabled}
							<p class="mt-0.5 text-sm text-muted-foreground">
								{m.settings_authenticator_enabled()}
							</p>
							<p class="mt-0.5 text-sm text-muted-foreground">
								{m.settings_totp_setup_enabled_body()}
							</p>
						{:else if !totpSetupChallengeId && recoveryCodeFlow !== 'setup'}
							<Disclosure
								summary={m.settings_totp_setup_steps_label()}
								summaryClass="min-h-8 py-1 font-normal text-muted-foreground [@media(pointer:coarse)]:min-h-11 [&_.truncate]:whitespace-normal"
								data-testid="totp-setup-steps"
							>
								<ol
									class="list-decimal space-y-1.5 ps-5 text-sm leading-5 text-muted-foreground marker:font-medium marker:text-foreground"
								>
									<li>{m.settings_totp_setup_step_choose()}</li>
									<li>{m.settings_totp_setup_step_reauth()}</li>
									<li>{m.settings_totp_setup_step_add()}</li>
									<li>{m.settings_totp_setup_step_code()}</li>
									<li>{m.settings_totp_setup_step_recovery()}</li>
									<li>{m.settings_totp_setup_step_complete()}</li>
								</ol>
							</Disclosure>
						{/if}
					</div>

					{#if securityStatus?.totp_enabled}
						{#if recoveryCodeFlow === 'regenerate' && recoveryCodes.length > 0}
							{@render recoveryCodePanel()}
						{:else}
							{#if passwordReauthUsable}
								<div class="max-w-sm space-y-2">
									<Label for="totp-management-password">
										{m.settings_current_password()}
									</Label>
									<Input
										id="totp-management-password"
										type="password"
										bind:value={totpCurrentPassword}
										autocomplete="current-password"
										placeholder={m.settings_password_required_recovery_codes()}
									/>
								</div>
							{:else}
								<p class="text-sm text-muted-foreground">{m.settings_step_up_body()}</p>
							{/if}

							{#if recoveryCodesRemaining !== null}
								<InlineNotice
									tone={recoveryCodesRemaining <= 2 ? 'warning' : 'info'}
									message={recoveryCodesRemainingLabel(recoveryCodesRemaining)}
								/>
							{/if}

							<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
								<Button
									multiline
									class={actionClass}
									type="button"
									variant="outline"
									onclick={() => void checkRecoveryCodeStatus()}
									disabled={totpActionDisabled}
								>
									{m.settings_check_recovery_codes()}
								</Button>
								<Button
									multiline
									class={actionClass}
									type="button"
									variant="outline"
									onclick={() => void regenerateRecoveryCodes()}
									disabled={totpActionDisabled}
								>
									{m.settings_generate_recovery_codes()}
								</Button>
								<Button
									type="button"
									variant="ghost"
									multiline
									class={`${actionClass} text-destructive hover:text-destructive`}
									onclick={() => requestSecurityAction({ kind: 'totp' })}
									disabled={totpActionDisabled}
								>
									{m.settings_disable_authenticator()}
								</Button>
							</div>
						{/if}
					{:else}
						{#if totpSetupError}
							<InlineNotice tone="error" message={totpSetupError} />
						{/if}
						{#if recoveryCodeFlow === 'setup' && recoveryCodes.length > 0}
							{@render recoveryCodePanel()}
						{:else if totpSetupChallengeId}
							<div class="space-y-4" data-feedback-redact>
								<p class="text-sm text-muted-foreground">{m.settings_totp_setup_keep_open()}</p>
								<div class="space-y-2">
									<div>
										<p class="text-sm font-medium">
											{m.settings_totp_setup_scan_title()}
										</p>
										<p class="mt-1 text-sm leading-5 text-muted-foreground">
											{m.settings_totp_setup_scan_body()}
										</p>
									</div>
									<img
										src={totpQRCodeDataURL}
										alt={m.settings_totp_setup_qr_alt()}
										class="aspect-square w-56 max-w-full rounded-lg border bg-white p-2"
										data-testid="totp-setup-qr-code"
									/>
								</div>
								<div class="space-y-2">
									<div>
										<Label for="totp-manual-entry-key">{m.settings_manual_key()}</Label>
										<p
											id="totp-manual-entry-key-help"
											class="mt-1 text-sm leading-5 text-muted-foreground"
										>
											{m.settings_totp_setup_manual_body()}
										</p>
									</div>
									<div class="flex max-w-lg flex-col gap-2 @lg:flex-row">
										<Input
											id="totp-manual-entry-key"
											value={totpManualEntryKey}
											readonly
											aria-describedby="totp-manual-entry-key-help totp-manual-entry-key-status"
											class="font-mono text-xs tracking-wide"
											data-testid="totp-manual-entry-key"
											onfocus={(event) => event.currentTarget.select()}
										/>
										<Button
											type="button"
											variant="outline"
											multiline
											class={actionClass}
											onclick={() => void copyTOTPSetupKey()}
										>
											<ThemeIcon role="copy" class="me-2 size-4" />
											{m.settings_totp_setup_copy_key()}
										</Button>
									</div>
									<p
										id="totp-manual-entry-key-status"
										class="text-xs text-muted-foreground"
										role="status"
										aria-live="polite"
									>
										{#if totpSetupKeyCopyState === 'copied'}
											{m.settings_totp_setup_key_copied()}
										{:else if totpSetupKeyCopyState === 'failed'}
											{m.settings_totp_setup_key_copy_failed()}
										{/if}
									</p>
								</div>
								<div class="max-w-sm space-y-2">
									<Label for="totp-code">{m.settings_totp_code()}</Label>
									<Input
										id="totp-code"
										bind:value={totpCode}
										inputmode="numeric"
										autocomplete="one-time-code"
										pattern="[0-9]{6}"
										maxlength={6}
										placeholder="123456"
										oninput={() => (totpSetupError = '')}
									/>
								</div>
								<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
									<Button
										multiline
										class={actionClass}
										type="button"
										onclick={() => void confirmTOTPSetup()}
										disabled={securityBusy || !isAuthenticatorCodeReady(totpCode)}
									>
										{m.settings_verify_authenticator()}
									</Button>
									<Button
										multiline
										class={actionClass}
										type="button"
										variant="ghost"
										onclick={cancelTOTPSetup}
										disabled={securityBusy}
									>
										{m.settings_cancel_authenticator_setup()}
									</Button>
								</div>
							</div>
						{:else}
							<div class="flex flex-col gap-2 @lg:flex-row @lg:items-end">
								{#if passwordReauthUsable}
									<div class="min-w-0 flex-1 space-y-2">
										<Label for="totp-password">{m.settings_current_password()}</Label>
										<Input
											id="totp-password"
											type="password"
											bind:value={totpCurrentPassword}
											autocomplete="current-password"
											placeholder={m.settings_password_required_setup()}
										/>
									</div>
								{:else}
									<p class="min-w-0 flex-1 text-sm text-muted-foreground">
										{m.settings_step_up_body()}
									</p>
								{/if}
								<Button
									type="button"
									variant="outline"
									multiline
									class={actionClass}
									onclick={() => void startTOTPSetup()}
									disabled={totpActionDisabled}
								>
									{m.settings_start_authenticator()}
								</Button>
							</div>
						{/if}
					{/if}
				</div>

				<div class="space-y-3 pt-4">
					<div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
						<div class="min-w-0 grow basis-36">
							<h4 id="security-passkeys-title" class="text-sm font-medium">
								{m.settings_passkeys()}
							</h4>
							{#if passkeyCount === 0}
								<p class="mt-0.5 text-sm text-muted-foreground">{m.settings_no_passkeys()}</p>
							{/if}
						</div>
						{#if !passkeyFormOpen}
							<Button
								multiline
								class={compactActionClass}
								id="security-passkey-add"
								type="button"
								variant="outline"
								size="sm"
								onclick={() => {
									passkeyFormOpen = true;
									void focusRevealed(passwordReauthUsable ? 'passkey-password' : 'passkey-name');
								}}
							>
								{m.settings_add_passkey()}
							</Button>
						{/if}
					</div>

					{#if passkeyCount > 0}
						<ul class="divide-y border-y">
							{#each securityStatus?.passkeys ?? [] as passkey (passkey.id)}
								{@const removing = passkeyRemoval?.id === passkey.id}
								<li class="flex flex-wrap items-center gap-2 py-3" class:items-end={removing}>
									<div class={removing ? 'w-full' : 'min-w-0 grow basis-36'}>
										<p id={`passkey-${passkey.id}`} class="text-sm font-medium wrap-anywhere">
											{passkey.name}
										</p>
										<p class="text-xs text-muted-foreground">
											{#if passkey.last_used_at && passkey.last_used_at !== '0001-01-01T00:00:00Z'}
												{m.settings_token_last_used({
													date: formatDateTime(passkey.last_used_at)
												})}
											{:else}
												{m.settings_passkey_added_on({
													date: formatDateTime(passkey.created_at)
												})}
											{/if}
										</p>
									</div>
									{#if removing && passkeyRemoval}
										<div class="min-w-0 basis-full space-y-2 @lg:flex-1">
											<Label for="passkey-removal-password">{m.settings_current_password()}</Label>
											<Input
												id="passkey-removal-password"
												type="password"
												autocomplete="current-password"
												aria-describedby={`passkey-${passkey.id}`}
												bind:value={passkeyRemoval.password}
											/>
										</div>
										<Button
											variant="ghost"
											disabled={securityBusy}
											onclick={() => {
												passkeyRemoval = null;
												passkeyError = '';
												void focusRevealed(`remove-passkey-${passkey.id}`);
											}}
										>
											{m.common_cancel()}
										</Button>
									{/if}
									<Button
										id={`remove-passkey-${passkey.id}`}
										aria-describedby={`passkey-${passkey.id}`}
										variant={removing ? 'destructive' : 'ghost'}
										size={removing ? 'default' : 'sm'}
										multiline
										class={removing
											? actionClass
											: `${compactActionClass} text-destructive hover:text-destructive`}
										onclick={() => void removePasskey(passkey.id)}
										disabled={securityBusy ||
											!hasStepUpMethod ||
											(removing && !passkeyRemoval?.password)}
									>
										{m.common_remove()}
									</Button>
								</li>
							{/each}
						</ul>
					{/if}

					{#if passkeyError}
						<InlineNotice tone="error" message={passkeyError} />
					{/if}
					{#if passkeyFormOpen}
						<div id="security-passkey-form" class="space-y-4">
							<div class="grid max-w-2xl gap-4 @lg:grid-cols-2">
								{#if passwordReauthUsable}
									<div class="space-y-2">
										<Label for="passkey-password">{m.settings_current_password()}</Label>
										<Input
											id="passkey-password"
											type="password"
											bind:value={passkeyCurrentPassword}
											autocomplete="current-password"
											placeholder={m.settings_password_required_passkeys()}
										/>
									</div>
								{:else}
									<p class="self-end text-sm text-muted-foreground">
										{m.settings_step_up_body()}
									</p>
								{/if}
								<div class="space-y-2">
									<Label for="passkey-name">{m.settings_passkey_name()}</Label>
									<Input
										id="passkey-name"
										bind:value={newPasskeyName}
										placeholder={m.settings_passkey_name_placeholder()}
									/>
								</div>
							</div>
							<div class="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap">
								<Button
									multiline
									class={actionClass}
									onclick={addPasskey}
									disabled={securityBusy ||
										(passwordReauthUsable ? passkeyCurrentPassword.length === 0 : !hasStepUpMethod)}
								>
									{m.settings_add_passkey()}
								</Button>
								<Button
									type="button"
									variant="ghost"
									onclick={closePasskeyForm}
									disabled={securityBusy}
								>
									{m.common_cancel()}
								</Button>
							</div>
						</div>
					{/if}
				</div>
			</div>
		</section>

		<section class="space-y-2 border-t pt-6" aria-labelledby="security-sessions-title">
			<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<h3 id="security-sessions-title" class="text-base font-semibold">
					{m.settings_active_sessions()}
				</h3>
				<Button
					multiline
					class={compactActionClass}
					variant="ghost"
					size="sm"
					onclick={() => void loadAuthSessions({ refresh: true })}
					disabled={authSessionsLoading}
				>
					{#if authSessionsLoading}
						<ProtectedIcon
							icon="loading"
							class="me-2 h-4 w-4 animate-spin motion-reduce:animate-none"
						/>
					{/if}
					{m.common_refresh()}
				</Button>
			</div>

			{#if authSessionsError}
				<InlineNotice tone={authSessionsReady ? 'warning' : 'error'} message={authSessionsError} />
			{/if}

			{#if authSessionsLoading && !authSessionsReady}
				<PageLoading layout="list" label={m.common_loading()} items={2} />
			{:else if authSessionsReady && authSessions.length === 0}
				<p class="text-sm text-muted-foreground">{m.settings_no_sessions()}</p>
			{:else if authSessionsReady}
				<ul class="divide-y" data-testid="auth-session-list">
					{#each authSessions as session (session.id)}
						<li
							class="grid grid-cols-1 items-center gap-x-3 gap-y-1 py-3 @min-[16rem]:grid-cols-[minmax(0,1fr)_auto]"
							data-testid="auth-session-row"
						>
							<div class="flex flex-wrap items-center gap-2" id={`session-${session.id}`}>
								{#if session.user_agent?.trim()}
									<Disclosure
										summary={formatSessionUserAgent(session.user_agent)}
										class="max-w-full min-w-0"
										summaryClass="min-h-8 py-1 [@media(pointer:coarse)]:min-h-11 [&_.truncate]:whitespace-normal"
									>
										<p class="text-xs text-muted-foreground" dir="ltr">{session.user_agent}</p>
									</Disclosure>
								{:else}
									<p class="text-sm font-medium">{m.settings_unknown_browser()}</p>
								{/if}
								{#if session.current}
									<Badge>{m.settings_current()}</Badge>
								{/if}
							</div>
							<div
								id={`session-meta-${session.id}`}
								class="col-span-full flex flex-col gap-x-4 gap-y-1 text-xs text-muted-foreground @2xl:flex-row @2xl:flex-wrap"
							>
								<span><bdi>{session.ip_address || m.settings_unknown_ip()}</bdi></span>
								<span class="@2xl:border-s @2xl:ps-4"
									>{m.settings_last_used()}
									<bdi>{formatSessionTime(session.last_used_at)}</bdi></span
								>
								<span class="@2xl:border-s @2xl:ps-4"
									>{m.settings_expires()} <bdi>{formatSessionTime(session.expires_at)}</bdi></span
								>
							</div>
							<Button
								variant="ghost"
								aria-describedby={`session-${session.id} session-meta-${session.id}`}
								size="sm"
								multiline
								class={`${compactActionClass} justify-self-start text-destructive hover:text-destructive @min-[16rem]:col-start-2 @min-[16rem]:row-start-1`}
								onclick={() => requestSecurityAction({ kind: 'session', session })}
								disabled={Boolean(authSessionBusyID)}
							>
								{#if authSessionBusyID === session.id}
									<ProtectedIcon
										icon="loading"
										class="me-2 h-4 w-4 animate-spin motion-reduce:animate-none"
									/>
								{/if}
								{session.current ? m.common_sign_out() : m.settings_revoke()}
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<AccountDataCard
			email={securityStatus?.user.email ?? profileEmail}
			hasPassword={passwordReauthUsable}
			{reauthProviderID}
			hasPasskey={passkeyCount > 0}
			onPasswordChanged={refreshPasswordState}
		/>
	</div>
{/if}

<DestructiveConfirmDialog
	bind:open={destructiveDialogOpen}
	mark="stop"
	title={destructiveActionTitle()}
	description={destructiveActionDescription()}
	confirmLabel={destructiveActionConfirmLabel()}
	onConfirm={confirmDestructiveAction}
/>
