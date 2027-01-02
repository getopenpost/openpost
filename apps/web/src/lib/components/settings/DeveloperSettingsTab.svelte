<script lang="ts">
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { onDestroy, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { client } from '#lib/api/client.ts';
	import {
		apiTokensQueryOptions,
		developerQueryKeys,
		mcpActivityQueryOptions,
		oidcIdentitiesQueryOptions,
		OpenPostQueryError,
		securityStatusQueryOptions
	} from '@openpost/query-catalog';
	import { acquireReauthGrant, hasReauthGrant } from '#lib/auth/reauth.ts';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { developerQueryAPI } from '#lib/query/developer.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import * as Select from '@openpost/ui/components/select';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as Panel from '@openpost/ui/components/panel';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PasswordField from '#lib/components/password-field.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import {
		activeReauthProviderID,
		apiTokenCustomExpiryMax,
		apiTokenCustomExpiryMin,
		apiTokenExpiryRequest,
		apiTokenScopeOptions as apiTokenScopes,
		isAPITokenScope,
		type APITokenScope,
		type APITokenSummary,
		type APITokenExpiryPreset,
		type MCPActivityItem
	} from '#lib/settings/settings-data.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ConnectedApplicationsSettings from './ConnectedApplicationsSettings.svelte';
	import MCPConnectSettings from './MCPConnectSettings.svelte';
	import { formatRecordTime } from '#lib/relative-time.ts';
	import { formatCount } from '#lib/format-number.ts';

	const authState = $derived($auth);
	const unsavedChanges = getOptionalUnsavedChanges();
	let apiTokens = $state<APITokenSummary[]>([]);
	let apiTokensLoading = $state(true);
	let apiTokensLoadError = $state('');
	let apiTokenError = $state('');
	let mcpActivity = $state.raw<MCPActivityItem[]>([]);
	let mcpActivityLoading = $state(true);
	let mcpActivityError = $state('');
	let apiTokenBusy = $state(false);
	let apiTokenName = $state('OpenPost MCP');
	let apiTokenScope = $state<APITokenScope>('mcp:read');
	let apiTokenWorkspaceScope = $state('current');
	let apiTokenExpiryPreset = $state<APITokenExpiryPreset>('90');
	let apiTokenCustomExpiry = $state('');
	let savedAPITokenDraft = $state(
		JSON.stringify({
			name: 'OpenPost MCP',
			scope: 'mcp:read',
			workspace: 'current',
			expiry: '90',
			customExpiry: ''
		})
	);
	let createdAPIToken = $state('');
	let tokenPanelOpen = $state(false);
	const createTokenAction = 'security.token.create';
	const hasPassword = $derived(authState.user?.password_usable ?? false);
	let tokenPassword = $state('');
	let confirmingPerson = $state(false);
	let apiTokenCopyState = $state<'idle' | 'copied' | 'failed'>('idle');
	let apiTokenCopyResetTimer: ReturnType<typeof setTimeout> | undefined;
	const apiTokenCopySuccessLifetime = 2000;
	let loadedAPITokensUserID = $state('');
	let attemptedAPITokensUserID = '';
	let apiTokensRequestUserID = '';
	let loadedMCPActivityUserID = $state('');
	let attemptedMCPActivityUserID = '';
	let apiTokensRequestSequence = 0;
	let mcpActivityRequestSequence = 0;
	let mcpActivityRequestUserID = '';
	let tokenMutationSequence = 0;
	let tokenCreationSequence = 0;
	let activeDeveloperUserID = '';
	let activeDeveloperWorkspaceID = '';
	let revokeDialogOpen = $state(false);
	let pendingTokenID = $state('');
	const apiTokensReady = $derived(
		Boolean(authState.user?.id) && loadedAPITokensUserID === authState.user?.id
	);
	const mcpActivityReady = $derived(
		Boolean(authState.user?.id) && loadedMCPActivityUserID === authState.user?.id
	);
	const reportAPITokensInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.apiTokens
	);
	const reportMCPActivityInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.mcpActivity
	);
	$effect(() => reportAPITokensInitialLoad(apiTokensLoading && !apiTokensReady));
	$effect(() => reportMCPActivityInitialLoad(mcpActivityLoading && !mcpActivityReady));

	function resetAPITokenCopyFeedback(): void {
		clearTimeout(apiTokenCopyResetTimer);
		apiTokenCopyState = 'idle';
	}

	function requestTokenRevocation(tokenID: string) {
		if (!activeDeveloperUserID) return;
		pendingTokenID = tokenID;
		revokeDialogOpen = true;
	}

	async function confirmTokenRevocation(): Promise<DestructiveActionOutcome> {
		if (!pendingTokenID) return { ok: false };
		const ok = await revokeAPIToken(pendingTokenID);
		const message = ok ? undefined : apiTokenError;
		if (!ok) apiTokenError = '';
		return { ok, message };
	}

	function apiTokenScopeLabel(value: string) {
		if (value === 'api:read') return m.settings_token_scope_api_read();
		if (value === 'api:write') return m.settings_token_scope_api_write();
		if (value === 'mcp:read') return m.settings_token_scope_mcp_read();
		if (value === 'mcp:full') return m.settings_token_scope_mcp();
		if (value === 'cli:full') return m.settings_token_scope_cli();
		return value;
	}

	function apiTokenScopeDescription(value: string) {
		if (value === 'api:read') return m.settings_token_scope_api_read_description();
		if (value === 'api:write') return m.settings_token_scope_api_write_description();
		if (value === 'mcp:read') return m.settings_token_scope_mcp_read_description();
		if (value === 'mcp:full') return m.settings_token_scope_mcp_description();
		if (value === 'cli:full') return m.settings_token_scope_cli_description();
		return '';
	}

	function apiTokenStatusLabel(status: APITokenSummary['status']) {
		if (status === 'expired') return m.settings_token_status_expired();
		if (status === 'revoked') return m.settings_token_status_revoked();
		return m.workflows_active();
	}

	const expiryLabels = $derived({
		'30': m.settings_token_expiry_30_days(),
		'90': m.settings_token_expiry_90_days(),
		'365': m.settings_token_expiry_one_year(),
		never: m.settings_never(),
		custom: m.settings_token_expiry_custom()
	} satisfies Record<APITokenExpiryPreset, string>);

	function mcpStatusLabel(status: string) {
		if (status === 'success') return m.settings_mcp_status_success();
		if (status === 'error') return m.settings_mcp_status_error();
		if (status === 'failed') return m.settings_mcp_status_failed();
		if (status === 'pending') return m.common_pending();
		return status;
	}

	async function loadAPITokens(userID = authState.user?.id ?? '') {
		if (!userID) return;
		attemptedAPITokensUserID = userID;
		const requestSequence = ++apiTokensRequestSequence;
		apiTokensRequestUserID = userID;
		if (loadedAPITokensUserID && loadedAPITokensUserID !== userID) apiTokens = [];
		const options = apiTokensQueryOptions(developerQueryAPI);
		const cached = queryClient.getQueryData<APITokenSummary[]>(options.queryKey);
		if (cached !== undefined) {
			apiTokens = cached;
			loadedAPITokensUserID = userID;
		}
		apiTokensLoading = cached === undefined && loadedAPITokensUserID !== userID;
		apiTokensLoadError = '';
		try {
			const data = await queryClient.fetchQuery(options);
			if (requestSequence !== apiTokensRequestSequence || authState.user?.id !== userID) return;
			apiTokens = data;
			loadedAPITokensUserID = userID;
		} catch (e) {
			if (requestSequence !== apiTokensRequestSequence || authState.user?.id !== userID) return;
			if (e instanceof OpenPostQueryError && (e.status === 401 || e.status === 403)) {
				queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
				apiTokens = [];
				loadedAPITokensUserID = '';
			}
			apiTokensLoadError = toUserMessage(e, m.settings_tokens_load_failed());
		} finally {
			if (requestSequence === apiTokensRequestSequence) {
				apiTokensRequestUserID = '';
				apiTokensLoading = false;
			}
		}
	}

	async function loadMCPActivity(loadOptions: { refresh?: boolean; userID?: string } = {}) {
		const userID = loadOptions.userID ?? authState.user?.id ?? '';
		if (!userID) return;
		attemptedMCPActivityUserID = userID;
		const requestSequence = ++mcpActivityRequestSequence;
		mcpActivityRequestUserID = userID;
		if (loadedMCPActivityUserID && loadedMCPActivityUserID !== userID) mcpActivity = [];
		const options = mcpActivityQueryOptions(developerQueryAPI, 8);
		const cached = queryClient.getQueryData<MCPActivityItem[]>(options.queryKey);
		if (cached !== undefined) {
			mcpActivity = cached;
			loadedMCPActivityUserID = userID;
		}
		mcpActivityLoading = cached === undefined && loadedMCPActivityUserID !== userID;
		mcpActivityError = '';
		try {
			if (loadOptions.refresh) {
				await queryClient.invalidateQueries({ queryKey: options.queryKey });
			}
			const data = await queryClient.fetchQuery(options);
			if (requestSequence !== mcpActivityRequestSequence || authState.user?.id !== userID) return;
			mcpActivity = data;
			loadedMCPActivityUserID = userID;
		} catch (e) {
			if (requestSequence !== mcpActivityRequestSequence || authState.user?.id !== userID) return;
			if (e instanceof OpenPostQueryError && (e.status === 401 || e.status === 403)) {
				queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
				mcpActivity = [];
				loadedMCPActivityUserID = '';
			}
			mcpActivityError = toUserMessage(e, m.settings_action_failed());
		} finally {
			if (requestSequence === mcpActivityRequestSequence) {
				mcpActivityRequestUserID = '';
				mcpActivityLoading = false;
			}
		}
	}

	/** How someone without a password shows that it is them. Neither: the server decides. */
	async function confirmationMethods() {
		const [security, identities] = await Promise.all([
			queryClient.fetchQuery(securityStatusQueryOptions(authQueryAPI)),
			queryClient.fetchQuery(oidcIdentitiesQueryOptions(authQueryAPI))
		]);
		return {
			hasPasskey: (security.passkeys?.length ?? 0) > 0,
			providerID: activeReauthProviderID(identities)
		};
	}

	/** The grant to send, empty when none applies, or null when the person has to come back. */
	async function confirmPerson(isCurrent: () => boolean): Promise<string | null> {
		if (hasPassword) return '';
		const methods = await confirmationMethods();
		if (!methods.hasPasskey && !methods.providerID) return '';
		return acquireReauthGrant(createTokenAction, { ...methods, isCurrent });
	}

	async function createAPIToken() {
		const userID = authState.user?.id ?? '';
		if (apiTokenBusy || !userID || userID !== activeDeveloperUserID) return;
		const selectedWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (selectedWorkspaceID !== activeDeveloperWorkspaceID) return;
		const creationSequence = ++tokenCreationSequence;
		const isCurrentCreation = () =>
			creationSequence === tokenCreationSequence &&
			authState.user?.id === userID &&
			activeDeveloperUserID === userID &&
			activeDeveloperWorkspaceID === selectedWorkspaceID &&
			(workspaceCtx.currentWorkspace?.id ?? '') === selectedWorkspaceID;
		apiTokenBusy = true;
		apiTokenError = '';
		createdAPIToken = '';
		resetAPITokenCopyFeedback();
		const name = apiTokenName.trim();
		if (!name) {
			apiTokenError = m.settings_token_name_required();
			apiTokenBusy = false;
			return;
		}
		const workspaceID = apiTokenWorkspaceScope === 'current' ? selectedWorkspaceID : '';
		const expiry = apiTokenExpiryRequest(apiTokenExpiryPreset, apiTokenCustomExpiry);
		if (!expiry) {
			apiTokenError = m.settings_token_expiry_description();
			apiTokenBusy = false;
			return;
		}
		const body = {
			name,
			scope: apiTokenScope,
			workspace_id: workspaceID,
			...expiry
		};
		try {
			const grant = await confirmPerson(isCurrentCreation);
			if (grant === null || !isCurrentCreation()) return;
			const result = await client.POST('/api-tokens', {
				body: {
					...body,
					current_password: tokenPassword || undefined,
					reauth_grant: grant || undefined
				}
			});
			const { data } = result;
			if (!data) {
				if (isCurrentCreation() && hasPassword && result.response.status === 401) {
					apiTokenError = m.reauth_password_failed();
					return;
				}
				throw apiProblem(result);
			}
			if (get(auth).user?.id !== userID) return;
			await queryClient.invalidateQueries({
				queryKey: developerQueryKeys.apiTokens()
			});
			if (!isCurrentCreation()) return;
			createdAPIToken = data.token;
			tokenPanelOpen = false;
			apiTokenName = '';
			savedAPITokenDraft = apiTokenDraftSnapshot();
			await loadAPITokens(userID);
		} catch (e) {
			if (isCurrentCreation()) {
				apiTokenError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (isCurrentCreation()) apiTokenBusy = false;
		}
	}

	function apiTokenDraftSnapshot() {
		return JSON.stringify({
			name: apiTokenName,
			scope: apiTokenScope,
			workspace: apiTokenWorkspaceScope,
			expiry: apiTokenExpiryPreset,
			customExpiry: apiTokenCustomExpiry
		});
	}

	async function copyCreatedAPIToken() {
		const userID = authState.user?.id ?? '';
		const creationSequence = tokenCreationSequence;
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		const token = createdAPIToken;
		const isCurrentRequest = () =>
			Boolean(token) &&
			creationSequence === tokenCreationSequence &&
			authState.user?.id === userID &&
			activeDeveloperUserID === userID &&
			activeDeveloperWorkspaceID === workspaceID &&
			(workspaceCtx.currentWorkspace?.id ?? '') === workspaceID &&
			createdAPIToken === token;
		if (!userID || !isCurrentRequest()) return;
		try {
			await writeClipboardText(token);
			if (!isCurrentRequest()) return;
			apiTokenCopyState = 'copied';
			clearTimeout(apiTokenCopyResetTimer);
			apiTokenCopyResetTimer = setTimeout(() => {
				if (isCurrentRequest()) apiTokenCopyState = 'idle';
			}, apiTokenCopySuccessLifetime);
		} catch {
			if (!isCurrentRequest()) return;
			clearTimeout(apiTokenCopyResetTimer);
			apiTokenCopyState = 'failed';
		}
	}

	async function revokeAPIToken(tokenID: string) {
		const userID = authState.user?.id ?? '';
		if (!userID || userID !== activeDeveloperUserID) return false;
		const mutationSequence = ++tokenMutationSequence;
		apiTokenBusy = true;
		apiTokenError = '';
		try {
			const { error: err } = await client.DELETE('/api-tokens/{id}', {
				params: { path: { id: tokenID } }
			});
			if (err) throw new Error(m.settings_action_failed(), { cause: err });
			if (get(auth).user?.id !== userID) return false;
			await queryClient.invalidateQueries({
				queryKey: developerQueryKeys.apiTokens()
			});
			if (
				mutationSequence !== tokenMutationSequence ||
				authState.user?.id !== userID ||
				activeDeveloperUserID !== userID
			)
				return false;
			await loadAPITokens(userID);
			if (
				mutationSequence !== tokenMutationSequence ||
				authState.user?.id !== userID ||
				activeDeveloperUserID !== userID
			)
				return false;
			showToast(m.settings_token_revoked(), 'success');
			return true;
		} catch (e) {
			if (
				mutationSequence === tokenMutationSequence &&
				authState.user?.id === userID &&
				activeDeveloperUserID === userID
			) {
				apiTokenError = toUserMessage(e, m.settings_action_failed());
			}
			return false;
		} finally {
			if (
				mutationSequence === tokenMutationSequence &&
				authState.user?.id === userID &&
				activeDeveloperUserID === userID
			)
				apiTokenBusy = false;
		}
	}

	function resetTokenDraft() {
		apiTokenName = 'OpenPost MCP';
		apiTokenScope = 'mcp:read';
		apiTokenWorkspaceScope = 'current';
		apiTokenExpiryPreset = '90';
		apiTokenCustomExpiry = '';
		tokenPassword = '';
		savedAPITokenDraft = apiTokenDraftSnapshot();
	}

	async function openTokenPanel() {
		createdAPIToken = '';
		apiTokenError = '';
		resetAPITokenCopyFeedback();
		resetTokenDraft();
		if (!hasPassword && !hasReauthGrant(createTokenAction)) {
			// A sign-in service takes the person away from this page, so it comes
			// before the form. The page opens the form when they return.
			const userID = activeDeveloperUserID;
			confirmingPerson = true;
			try {
				const methods = await confirmationMethods();
				if (activeDeveloperUserID !== userID) return;
				if (!methods.hasPasskey && methods.providerID) {
					await acquireReauthGrant(createTokenAction, {
						...methods,
						isCurrent: () => activeDeveloperUserID === userID
					});
					return;
				}
			} catch (e) {
				if (activeDeveloperUserID === userID) {
					apiTokenError = toUserMessage(e, m.reauth_identity_start_failed());
				}
				return;
			} finally {
				confirmingPerson = false;
			}
		}
		tokenPanelOpen = true;
	}

	// Closing the panel drops the draft, so leaving the page never asks about it.
	$effect(() => {
		if (!tokenPanelOpen) untrack(resetTokenDraft);
	});

	function resetActorScopedState() {
		tokenPanelOpen = false;
		tokenMutationSequence += 1;
		tokenCreationSequence += 1;
		apiTokenBusy = false;
		apiTokenError = '';
		createdAPIToken = '';
		resetAPITokenCopyFeedback();
		revokeDialogOpen = false;
		pendingTokenID = '';
		resetTokenDraft();
	}

	function retryAPITokens() {
		attemptedAPITokensUserID = '';
		void loadAPITokens();
	}

	function retryMCPActivity() {
		attemptedMCPActivityUserID = '';
		void loadMCPActivity({ refresh: true });
	}

	function workspaceLabel(workspaceID: string) {
		return (
			workspaceCtx.workspaces.find((workspace) => workspace.id === workspaceID)?.name || workspaceID
		);
	}

	const apiTokenScopeOptions = $derived(
		apiTokenScopes.map((value) => ({
			value,
			label: apiTokenScopeLabel(value),
			description: apiTokenScopeDescription(value)
		}))
	);
	const apiTokenWorkspaceOptions = $derived([
		{
			value: 'current',
			label: m.common_current_workspace(),
			description: workspaceCtx.currentWorkspace?.name ?? m.common_selected_workspace_only()
		},
		{
			value: 'all',
			label: m.common_all_workspaces(),
			description: m.settings_all_workspaces_body()
		}
	]);
	const developerDraftDirty = $derived(apiTokenDraftSnapshot() !== savedAPITokenDraft);

	$effect(() => {
		const userID = authState.user?.id ?? '';
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (userID !== activeDeveloperUserID) {
			activeDeveloperUserID = userID;
			resetActorScopedState();
			if (userID && hasReauthGrant(createTokenAction)) tokenPanelOpen = true;
		}
		if (workspaceID !== activeDeveloperWorkspaceID) {
			activeDeveloperWorkspaceID = workspaceID;
			tokenCreationSequence += 1;
			apiTokenBusy = false;
			apiTokenError = '';
			createdAPIToken = '';
			resetAPITokenCopyFeedback();
		}
		if (!authState.isAuthenticated || !userID) {
			apiTokensRequestSequence += 1;
			mcpActivityRequestSequence += 1;
			loadedAPITokensUserID = '';
			attemptedAPITokensUserID = '';
			apiTokensRequestUserID = '';
			loadedMCPActivityUserID = '';
			attemptedMCPActivityUserID = '';
			mcpActivityRequestUserID = '';
			apiTokens = [];
			mcpActivity = [];
			apiTokensLoading = false;
			mcpActivityLoading = false;
			apiTokensLoadError = '';
			mcpActivityError = '';
			return;
		}
		if (attemptedAPITokensUserID !== userID && apiTokensRequestUserID !== userID) {
			void loadAPITokens(userID);
		}
		if (attemptedMCPActivityUserID !== userID && mcpActivityRequestUserID !== userID) {
			void loadMCPActivity({ userID });
		}
	});

	onDestroy(() => {
		clearTimeout(apiTokenCopyResetTimer);
		apiTokensRequestSequence += 1;
		mcpActivityRequestSequence += 1;
		tokenMutationSequence += 1;
		tokenCreationSequence += 1;
	});

	$effect(() => {
		unsavedChanges?.set('developer-settings', developerDraftDirty, m.settings_unsaved_changes());
		unsavedChanges?.set(
			'developer-token-creation',
			apiTokenBusy,
			m.settings_token_creation_pending(),
			{ discardable: false }
		);
		return () => {
			unsavedChanges?.clear('developer-settings');
			unsavedChanges?.clear('developer-token-creation');
		};
	});
</script>

{#snippet accessOptions(options: { value: string; label: string; description: string }[])}
	<Select.Content class="max-w-[calc(100vw-2rem)]">
		{#each options as option (option.value)}
			<Select.Item value={option.value}>
				<div class="min-w-0 space-y-0.5 text-start wrap-anywhere whitespace-normal">
					<p>{option.label}</p>
					<p class="text-xs leading-5 text-muted-foreground">{option.description}</p>
				</div>
			</Select.Item>
		{/each}
	</Select.Content>
{/snippet}

<Panel.Root bind:open={tokenPanelOpen} onBeforeClose={() => !apiTokenBusy}>
	<Panel.Content>
		<Panel.Header title={m.settings_create_token()} />
		<form
			class="contents"
			onsubmit={(event) => {
				event.preventDefault();
				void createAPIToken();
			}}
		>
			<Panel.Body class="space-y-4">
				<div class="grid gap-4">
					<div class="min-w-0 space-y-2">
						<Label for="api-token-name">{m.settings_token_name()}</Label>
						<Input
							id="api-token-name"
							bind:value={apiTokenName}
							placeholder={m.settings_token_name_placeholder()}
							maxlength={120}
						/>
					</div>
					<div class="min-w-0 space-y-2">
						<Label for="api-token-scope">{m.settings_token_scope()}</Label>
						<Select.Root
							value={apiTokenScope}
							onValueChange={(value: string) => {
								if (value && isAPITokenScope(value)) apiTokenScope = value;
							}}
						>
							<Select.Trigger id="api-token-scope" data-testid="api-token-scope" class="w-full">
								{apiTokenScopeLabel(apiTokenScope)}
							</Select.Trigger>
							{@render accessOptions(apiTokenScopeOptions)}
						</Select.Root>
					</div>
					<div class="min-w-0 space-y-2">
						<Label for="api-token-workspace">{m.common_workspace_access()}</Label>
						<Select.Root
							value={apiTokenWorkspaceScope}
							onValueChange={(value: string) => value && (apiTokenWorkspaceScope = value)}
						>
							<Select.Trigger id="api-token-workspace" class="w-full">
								{apiTokenWorkspaceScope === 'current'
									? m.common_current_workspace()
									: m.common_all_workspaces()}
							</Select.Trigger>
							{@render accessOptions(apiTokenWorkspaceOptions)}
						</Select.Root>
					</div>
					<div class="min-w-0 space-y-2">
						<Label for="api-token-expiry">{m.settings_token_expiry()}</Label>
						<Select.Root
							value={apiTokenExpiryPreset}
							onValueChange={(value: string) =>
								value && (apiTokenExpiryPreset = value as APITokenExpiryPreset)}
						>
							<Select.Trigger id="api-token-expiry" class="w-full">
								{expiryLabels[apiTokenExpiryPreset]}
							</Select.Trigger>
							<Select.Content>
								{#each Object.entries(expiryLabels) as [value, label] (value)}
									<Select.Item {value}>{label}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
						{#if apiTokenExpiryPreset === 'never'}
							<p class="text-xs leading-5 text-muted-foreground">
								{m.settings_token_expiry_never_description()}
							</p>
						{:else if apiTokenExpiryPreset === 'custom'}
							<Label for="api-token-custom-expiry">{m.settings_token_custom_expiry()}</Label>
							<Input
								id="api-token-custom-expiry"
								type="date"
								bind:value={apiTokenCustomExpiry}
								min={apiTokenCustomExpiryMin()}
								max={apiTokenCustomExpiryMax()}
							/>
						{/if}
					</div>
				</div>
				{#if hasPassword}
					<PasswordField
						id="api-token-password"
						label={m.settings_export_password()}
						bind:value={tokenPassword}
						autocomplete="current-password"
						disabled={apiTokenBusy}
						required
					/>
				{/if}
				{#if apiTokenScope === 'api:write'}
					<InlineNotice tone="warning" message={m.settings_token_scope_api_write_boundary()} />
				{:else if apiTokenScope === 'mcp:full'}
					<InlineNotice tone="warning" message={m.settings_token_scope_mcp_full_boundary()} />
				{/if}
				{#if apiTokenError}
					<InlineNotice tone="error" message={apiTokenError} />
				{/if}
			</Panel.Body>
			<Panel.Footer>
				<Panel.Close>
					{#snippet child({ props })}
						<Button {...props} variant="outline">{m.common_cancel()}</Button>
					{/snippet}
				</Panel.Close>
				<Button
					type="submit"
					disabled={apiTokenBusy ||
						!apiTokenName.trim() ||
						(hasPassword && !tokenPassword) ||
						(apiTokenExpiryPreset === 'custom' && !apiTokenCustomExpiry) ||
						(apiTokenWorkspaceScope === 'current' && !workspaceCtx.currentWorkspace)}
				>
					{#if apiTokenBusy}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{m.settings_create_token()}
				</Button>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>

<MCPConnectSettings />

<section id="api-tokens" class="@container scroll-mt-24 space-y-3">
	<SectionHeader title={m.settings_tokens_heading()}>
		{#snippet actions()}
			<Button
				variant="ghost"
				size="sm"
				href="https://openpo.st/docs/automate/api#make-your-first-request"
				target="_blank"
				rel="noreferrer"
			>
				{m.settings_token_docs()}
				<ThemeIcon role="external-link" class="size-4" aria-hidden="true" />
			</Button>
			<Button size="sm" onclick={openTokenPanel} disabled={confirmingPerson}>
				{m.settings_create_token()}
			</Button>
		{/snippet}
	</SectionHeader>
	{#if apiTokenError && !tokenPanelOpen}
		<InlineNotice tone="error" message={apiTokenError} />
	{/if}
	{#if createdAPIToken}
		<div
			class="space-y-2 rounded-lg border border-warning-foreground/25 bg-warning p-3 text-sm text-warning-foreground"
			data-feedback-redact
		>
			<p role="status" class="font-medium">{m.settings_copy_token_now()}</p>
			<div class="flex items-center gap-2">
				<Input
					class="min-w-0 flex-1 font-mono"
					value={createdAPIToken}
					readonly
					aria-label={m.settings_token_secret_label()}
					onclick={(event) => event.currentTarget.select()}
					onfocus={(event) => event.currentTarget.select()}
				/>
				<AsyncActionButton
					type="button"
					variant="outline"
					class="gap-2"
					state={apiTokenCopyState === 'copied'
						? 'success'
						: apiTokenCopyState === 'failed'
							? 'error'
							: 'idle'}
					label={m.common_copy()}
					successLabel={m.common_copied()}
					errorLabel={m.common_retry()}
					icon="copy"
					announce={false}
					onclick={copyCreatedAPIToken}
				/>
			</div>
			<p class={apiTokenCopyState === 'failed' ? 'mt-2' : 'sr-only'} aria-live="polite">
				{apiTokenCopyState === 'copied'
					? m.settings_token_copy_success()
					: apiTokenCopyState === 'failed'
						? m.settings_token_copy_failed()
						: ''}
			</p>
		</div>
	{/if}

	{#if apiTokensLoadError}
		<div data-testid="api-tokens-load-error">
			<InlineNotice tone={apiTokensReady ? 'warning' : 'error'} message={apiTokensLoadError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retryAPITokens} disabled={apiTokensLoading}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		</div>
	{/if}
	{#if apiTokensLoading && !apiTokensReady}
		<PageLoading layout="list" label={m.common_loading()} items={2} />
	{:else if apiTokensReady && apiTokens.length === 0}
		<p class="text-sm text-muted-foreground">{m.settings_no_tokens()}</p>
	{:else if apiTokens.length > 0}
		<ul class="divide-y" data-testid="api-token-list">
			{#each apiTokens as token (token.id)}
				<li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3 last:pb-0">
					<div
						class="min-w-0 flex-auto space-y-1 text-xs leading-5 wrap-anywhere text-muted-foreground"
					>
						<div class="flex flex-wrap items-center gap-2">
							<h3 id={'token-' + token.id} class="text-sm font-medium text-foreground">
								{token.name}
							</h3>
							{#if token.status !== 'active'}
								<Badge>{apiTokenStatusLabel(token.status)}</Badge>
							{/if}
						</div>
						<p>
							{apiTokenScopeLabel(token.scope)} ·
							{token.workspace_id ? workspaceLabel(token.workspace_id) : m.common_all_workspaces()} ·
							{m.settings_token_prefix()} <span class="font-mono">{token.token_prefix}</span>
						</p>
						<p>
							{m.settings_token_created({ date: formatRecordTime(token.created_at) })} ·
							{#if token.expires_at}
								{m.settings_expires()} {formatRecordTime(token.expires_at)}
							{:else}
								{m.settings_token_no_expiration()}
							{/if}
							· {token.last_used_at
								? m.settings_token_last_used({ date: formatRecordTime(token.last_used_at) })
								: m.settings_token_never_used()}
						</p>
					</div>
					{#if token.status !== 'revoked'}
						<Button
							variant="ghost"
							size="sm"
							class="ms-auto text-destructive hover:text-destructive"
							aria-describedby={'token-' + token.id}
							onclick={() => requestTokenRevocation(token.id)}
							disabled={apiTokenBusy}
						>
							{m.settings_revoke()}
						</Button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<section id="mcp-activity" class="@container scroll-mt-24 space-y-3 pt-4">
	<SectionHeader title={m.settings_mcp_activity()}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={retryMCPActivity} disabled={mcpActivityLoading}>
				{#if mcpActivityLoading}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{/if}
				{m.common_refresh()}
			</Button>
		{/snippet}
	</SectionHeader>

	{#if mcpActivityError}
		<div data-testid="mcp-activity-error">
			<InlineNotice tone={mcpActivityReady ? 'warning' : 'error'} message={mcpActivityError} />
		</div>
	{/if}

	{#if mcpActivityLoading && !mcpActivityReady}
		<PageLoading layout="list" label={m.common_loading()} items={2} />
	{:else if mcpActivityReady && mcpActivity.length === 0}
		<p data-testid="mcp-activity-empty" class="text-sm text-muted-foreground">
			{m.settings_no_mcp_activity()}
		</p>
	{:else if mcpActivityReady}
		<ul data-testid="mcp-activity-list" class="divide-y">
			{#each mcpActivity as call (call.id)}
				<li
					class="space-y-1 py-3 text-xs leading-5 wrap-anywhere text-muted-foreground first:pt-0 last:pb-0"
				>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h3 class="text-sm font-medium text-foreground">{call.tool_name}</h3>
						<Badge
							tone={call.status === 'success'
								? 'success'
								: call.status === 'pending'
									? 'neutral'
									: 'destructive'}
						>
							{mcpStatusLabel(call.status)}
						</Badge>
					</div>
					<p>
						{formatRecordTime(call.created_at)} · {formatCount(call.duration_ms)} ms
						{#if call.workspace_id}
							· {workspaceLabel(call.workspace_id)}
						{/if}
					</p>
					{#if call.client_name || call.client_scope}
						<p>
							{m.settings_mcp_client()}
							{call.client_name || apiTokenScopeLabel(call.client_scope ?? '')}
							{#if call.client_token_prefix}
								· <span class="font-mono">{call.client_token_prefix}</span>
							{/if}
						</p>
					{/if}
					{#if call.error_message}
						<p class="text-destructive">{call.error_message}</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<ConnectedApplicationsSettings />

<DestructiveConfirmDialog
	bind:open={revokeDialogOpen}
	mark="stop"
	title={m.settings_revoke_token_title()}
	description={m.settings_revoke_token_body()}
	confirmLabel={m.settings_revoke()}
	onConfirm={confirmTokenRevocation}
/>
