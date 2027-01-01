<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page, type ReadonlyURL } from '$app/state';
	import type { Readable } from 'svelte/store';
	import type { QueryClient } from '@tanstack/svelte-query';
	import {
		externalAuthorizationRequestQueryOptions,
		workspaceAccountsQueryOptions
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Badge } from '@openpost/ui/components/badge';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import * as Select from '@openpost/ui/components/select';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage, UserFacingError } from '#lib/errors.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { createOpenPostQueryAPI } from '#lib/query/api.ts';
	import { createExternalApplicationQueryAPI } from '#lib/query/external-applications.ts';
	import type { components } from '#lib/api/types.js';
	import type { SocialAccount, Workspace } from '#lib/api/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	const choiceClass =
		'min-h-11 min-w-0 cursor-pointer rounded-md px-2 py-2 text-sm/5 font-normal wrap-anywhere hover:bg-muted/60 focus-within:bg-muted transition-colors duration-[160ms] ease-out motion-reduce:transition-none';

	interface AuthorizationAuthState {
		user: { id: string } | null;
		isLoading: boolean;
		isAuthenticated: boolean;
	}

	interface OAuthAuthorizeDependencies {
		page: { url: ReadonlyURL };
		auth: Readable<AuthorizationAuthState>;
		workspace: { currentWorkspace: Workspace | null; workspaces: Workspace[] };
		get: typeof client.GET;
		post: typeof client.POST;
		cache: Pick<QueryClient, 'fetchQuery'>;
		navigate: typeof goto;
	}

	const defaultDependencies: OAuthAuthorizeDependencies = {
		page,
		auth,
		workspace: workspaceCtx,
		get: client.GET,
		post: client.POST,
		cache: queryClient,
		navigate: goto
	};

	let { dependencies = defaultDependencies }: { dependencies?: OAuthAuthorizeDependencies } =
		$props();
	let authStore = $derived(dependencies.auth);
	let externalQueryAPI = $derived(createExternalApplicationQueryAPI({ GET: dependencies.get }));
	let accountsQueryAPI = $derived(createOpenPostQueryAPI({ GET: dependencies.get }));

	let authState = $derived($authStore);
	let error = $state('');
	let submitting = $state(false);
	let redirecting = $state(false);
	let pendingDecision = $state<boolean | null>(null);
	let oauthWorkspaceScope = $state('current');
	let externalApplicationName = $state('');
	let externalRequestLoading = $state(false);
	let externalRequestFailed = $state(false);
	let selectedWorkspaceIDs = $state<string[]>([]);
	let accountsByWorkspace = $state<Record<string, SocialAccount[]>>({});
	let accountLoadingByWorkspace = $state<Record<string, boolean>>({});
	let accountErrorByWorkspace = $state<Record<string, string>>({});
	let selectedAccountIDs = $state<Record<string, string[]>>({});
	let allCurrentAccounts = $state<Record<string, boolean>>({});
	let initializedExternalSelection = false;
	const accountLoadPromises = new Map<string, Promise<void>>();

	let params = $derived({
		response_type: dependencies.page.url.searchParams.get('response_type') ?? '',
		client_id: dependencies.page.url.searchParams.get('client_id') ?? '',
		redirect_uri: dependencies.page.url.searchParams.get('redirect_uri') ?? '',
		scope: dependencies.page.url.searchParams.get('scope') ?? 'mcp:full',
		state: dependencies.page.url.searchParams.get('state') ?? '',
		code_challenge: dependencies.page.url.searchParams.get('code_challenge') ?? '',
		code_challenge_method: dependencies.page.url.searchParams.get('code_challenge_method') ?? '',
		resource: dependencies.page.url.searchParams.get('resource') ?? ''
	});

	let requestedScopes = $derived(
		(params.scope || 'mcp:full')
			.split(/[,\s]+/)
			.map((scope) => scope.trim())
			.filter(Boolean)
	);
	let isExternalApplication = $derived(
		params.client_id.startsWith('op_app_') ||
			!requestedScopes.some((scope) => scope.startsWith('mcp:'))
	);
	// MCP clients can request every scope in shared server discovery. Consent and
	// the token exchange must agree on the subset supported by the MCP resource.
	let scopes = $derived(
		isExternalApplication
			? requestedScopes
			: requestedScopes.filter((scope) => scope.startsWith('mcp:'))
	);

	let requestsMCPAccess = $derived(scopes.some((scope) => scope.startsWith('mcp:')));
	let requestedReadOnlyAccess = $derived(
		scopes.includes('mcp:read') && !scopes.includes('mcp:full')
	);
	let eligibleWorkspaces = $derived(
		dependencies.workspace.workspaces.filter((workspace) => workspace.role === 'admin')
	);
	let externalAccountsReady = $derived(
		selectedWorkspaceIDs.every(
			(workspaceID) =>
				accountsByWorkspace[workspaceID] !== undefined &&
				accountLoadingByWorkspace[workspaceID] !== true &&
				!accountErrorByWorkspace[workspaceID]
		)
	);
	let clientLabel = $derived(externalApplicationName || clientDisplayName(params.client_id));
	let redirectHost = $derived(hostname(params.redirect_uri));
	let requestError = $derived(validateRequest());
	let blocked = $derived(Boolean(requestError) || externalRequestFailed);
	let canDeny = $derived(Boolean(params.redirect_uri && params.client_id));
	const oauthWorkspaceOptions = $derived([
		{
			value: 'current',
			label: m.common_current_workspace(),
			description:
				dependencies.workspace.currentWorkspace?.name ?? m.common_selected_workspace_only()
		},
		{
			value: 'all',
			label: m.common_all_workspaces(),
			description: m.settings_all_workspaces_body()
		}
	]);
	const selectedOAuthWorkspaceScope = $derived(
		oauthWorkspaceOptions.find((option) => option.value === oauthWorkspaceScope) ??
			oauthWorkspaceOptions[0]
	);

	function currentPath() {
		return `${dependencies.page.url.pathname}${dependencies.page.url.search}`;
	}

	function loginRedirect() {
		return `/login?redirect=${encodeURIComponent(currentPath())}`;
	}

	function clientDisplayName(clientID: string) {
		if (!clientID) return m.oauth_authorize_default_client();
		const host = hostname(clientID);
		if (host) return host;
		return clientID;
	}

	function hostname(value: string) {
		try {
			return new URL(value).hostname;
		} catch {
			return '';
		}
	}

	function validateRequest() {
		if (params.response_type !== 'code') return m.oauth_authorize_missing_response_type();
		if (!params.client_id) return m.oauth_authorize_missing_client_id();
		if (!params.redirect_uri) return m.oauth_authorize_missing_redirect_uri();
		if (!params.code_challenge) return m.oauth_authorize_missing_pkce_challenge();
		if (params.code_challenge_method !== 'S256') return m.oauth_authorize_pkce_s256_required();
		return '';
	}

	async function submit(approved: boolean) {
		if (submitting) return;
		if (approved && requestError) {
			error = '';
			return;
		}
		if (!approved && (!params.redirect_uri || !params.client_id)) {
			error = '';
			return;
		}

		submitting = true;
		redirecting = false;
		pendingDecision = approved;
		error = '';

		const workspaceID =
			approved && oauthWorkspaceScope === 'current'
				? (dependencies.workspace.currentWorkspace?.id ?? '')
				: '';

		try {
			if (isExternalApplication) {
				if (approved) {
					await Promise.all(selectedWorkspaceIDs.map(loadAccounts));
					if (!selectedWorkspaceIDs.every((workspaceID) => accountsByWorkspace[workspaceID])) {
						throw new UserFacingError(m.accounts_load_failed());
					}
				}
				const body: components['schemas']['AuthorizeExternalApplicationInputBody'] = {
					approved,
					client_id: params.client_id,
					redirect_uri: params.redirect_uri,
					scope: params.scope,
					state: params.state,
					code_challenge: params.code_challenge,
					workspace_grants: selectedWorkspaceIDs.map((workspaceID) => ({
						workspace_id: workspaceID,
						all_current_accounts: allCurrentAccounts[workspaceID] === true,
						account_ids:
							allCurrentAccounts[workspaceID] === true
								? []
								: (selectedAccountIDs[workspaceID] ?? [])
					}))
				};
				const result = await dependencies.post('/external-applications/oauth/authorize', { body });
				if (result.error || !result.data?.redirect_url) throw apiProblem(result);
				navigateTo(result.data.redirect_url);
				redirecting = true;
				return;
			}
			const body: components['schemas']['CreateMCPOAuthAuthorizationInputBody'] = {
				...params,
				scope: scopes.join(' '),
				approved
			};
			if (workspaceID) body.workspace_id = workspaceID;
			const result = await dependencies.post('/mcp/oauth/authorize', { body });
			if (result.error || !result.data?.redirect_url) throw apiProblem(result);
			navigateTo(result.data.redirect_url);
			redirecting = true;
		} catch (cause) {
			error = toUserMessage(cause, m.oauth_authorize_failed());
		} finally {
			if (!redirecting) {
				submitting = false;
				pendingDecision = null;
			}
		}
	}

	function toggleWorkspace(workspaceID: string) {
		selectedWorkspaceIDs = selectedWorkspaceIDs.includes(workspaceID)
			? selectedWorkspaceIDs.filter((id) => id !== workspaceID)
			: [...selectedWorkspaceIDs, workspaceID];
	}

	function toggleAllWorkspaces() {
		selectedWorkspaceIDs =
			selectedWorkspaceIDs.length === eligibleWorkspaces.length
				? []
				: eligibleWorkspaces.map((workspace) => workspace.id);
	}

	function toggleAccount(workspaceID: string, accountID: string) {
		const selected = selectedAccountIDs[workspaceID] ?? [];
		selectedAccountIDs = {
			...selectedAccountIDs,
			[workspaceID]: selected.includes(accountID)
				? selected.filter((id) => id !== accountID)
				: [...selected, accountID]
		};
	}

	function setAllCurrentAccounts(workspaceID: string, checked: boolean) {
		allCurrentAccounts = { ...allCurrentAccounts, [workspaceID]: checked };
	}

	async function loadExternalApplication() {
		externalRequestLoading = true;
		externalRequestFailed = false;
		error = '';
		try {
			const data = await dependencies.cache.fetchQuery(
				externalAuthorizationRequestQueryOptions(
					externalQueryAPI,
					params.client_id,
					params.redirect_uri
				)
			);
			externalApplicationName = data.application.name;
		} catch (cause) {
			// Never offer to approve an application OpenPost could not identify.
			externalRequestFailed = true;
			error = toUserMessage(cause, m.oauth_authorize_failed());
		} finally {
			externalRequestLoading = false;
		}
	}

	function loadAccounts(workspaceID: string): Promise<void> {
		if (accountsByWorkspace[workspaceID] !== undefined) return Promise.resolve();
		const inFlight = accountLoadPromises.get(workspaceID);
		if (inFlight) return inFlight;
		accountLoadingByWorkspace = { ...accountLoadingByWorkspace, [workspaceID]: true };
		accountErrorByWorkspace = { ...accountErrorByWorkspace, [workspaceID]: '' };
		const request = (async () => {
			try {
				const accounts = (
					await dependencies.cache.fetchQuery(
						workspaceAccountsQueryOptions(accountsQueryAPI, workspaceID)
					)
				).filter((account) => account.is_active);
				accountsByWorkspace = { ...accountsByWorkspace, [workspaceID]: accounts };
				selectedAccountIDs = {
					...selectedAccountIDs,
					[workspaceID]: accounts.map((account) => account.id)
				};
			} catch (cause) {
				accountErrorByWorkspace = {
					...accountErrorByWorkspace,
					[workspaceID]: toUserMessage(cause, m.accounts_load_failed())
				};
			} finally {
				accountLoadingByWorkspace = { ...accountLoadingByWorkspace, [workspaceID]: false };
				accountLoadPromises.delete(workspaceID);
			}
		})();
		accountLoadPromises.set(workspaceID, request);
		return request;
	}

	$effect(() => {
		if (authState.isLoading) return;
		if (!authState.user && !authState.isAuthenticated) {
			dependencies.navigate(resolveAppPath(loginRedirect()));
			return;
		}
	});

	$effect(() => {
		if (!isExternalApplication || !authState.isAuthenticated || initializedExternalSelection)
			return;
		initializedExternalSelection = true;
		const currentID = dependencies.workspace.currentWorkspace?.id;
		const initialWorkspace = eligibleWorkspaces.find((workspace) => workspace.id === currentID);
		selectedWorkspaceIDs = initialWorkspace
			? [initialWorkspace.id]
			: eligibleWorkspaces.slice(0, 1).map((workspace) => workspace.id);
		void loadExternalApplication();
	});

	$effect(() => {
		if (!isExternalApplication) return;
		for (const workspaceID of selectedWorkspaceIDs) void loadAccounts(workspaceID);
	});
</script>

<svelte:head>
	<title
		>{isExternalApplication
			? m.oauth_authorize_app_title()
			: appBranding.title(m.oauth_authorize_title())}</title
	>
</svelte:head>

{#snippet botIcon()}
	<ThemeIcon role="assistant" class="size-6" />
{/snippet}

<StandaloneShell
	title={isExternalApplication ? m.oauth_authorize_app_heading() : m.oauth_authorize_title()}
	description={blocked
		? undefined
		: isExternalApplication
			? m.oauth_authorize_app_description({ client: clientLabel })
			: m.oauth_authorize_description({ client: clientLabel })}
	icon={botIcon}
	maxWidth="lg"
>
	{#if error || requestError}
		<InlineNotice tone="error" message={error || requestError} class="mb-4" />
	{/if}

	{#if blocked}
		<div class="grid gap-2">
			{#if externalRequestFailed && !requestError}
				<Button
					variant="focal"
					disabled={submitting || externalRequestLoading}
					onclick={() => void loadExternalApplication()}>{m.common_retry()}</Button
				>
			{/if}
			{#if canDeny}
				<Button variant="outline" disabled={submitting} onclick={() => void submit(false)}
					>{m.common_deny()}</Button
				>
			{:else}
				<Button variant="focal" href={resolve('/')}>{m.auth_account_deleted_home()}</Button>
			{/if}
		</div>
	{:else}
		<div class="space-y-5">
			<div class="rounded-md bg-muted/50 px-3 py-2.5 wrap-anywhere">
				<bdi class="block text-ui-start text-sm font-medium">{clientLabel}</bdi>
				{#if redirectHost}
					<p class="mt-0.5 text-xs text-muted-foreground">
						{m.oauth_authorize_redirects_to({ host: redirectHost })}
					</p>
				{/if}
			</div>

			<div class="space-y-2">
				<h2 id="requested-access" class="text-sm font-medium">{m.common_requested_access()}</h2>
				<ul class="flex flex-wrap gap-2" aria-labelledby="requested-access">
					{#each scopes as scope (scope)}
						<li class="min-w-0">
							<Badge class="max-w-full wrap-anywhere whitespace-normal">{scope}</Badge>
						</li>
					{:else}
						<li><Badge>mcp:full</Badge></li>
					{/each}
				</ul>
			</div>

			<InlineNotice
				tone={requestedReadOnlyAccess ? 'info' : 'warning'}
				message={isExternalApplication && !requestsMCPAccess
					? m.oauth_authorize_app_access_description()
					: requestedReadOnlyAccess
						? m.oauth_authorize_read_access_description()
						: isExternalApplication
							? m.oauth_authorize_app_full_access_description()
							: m.oauth_authorize_full_access_description()}
			/>

			{#if isExternalApplication}
				<div class="min-w-0 divide-y divide-border/70">
					<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-2">
						<p class="text-sm font-medium">{m.common_workspace_access()}</p>
						{#if eligibleWorkspaces.length > 1}
							<Label class={choiceClass}>
								<Checkbox
									checked={eligibleWorkspaces.length > 0 &&
										selectedWorkspaceIDs.length === eligibleWorkspaces.length}
									onCheckedChange={toggleAllWorkspaces}
								/>
								{m.oauth_authorize_all_eligible_workspaces()}
							</Label>
						{/if}
					</div>
					{#each eligibleWorkspaces as workspace (workspace.id)}
						<div class="min-w-0 py-1">
							<Label class={[choiceClass, 'font-medium']}>
								<Checkbox
									checked={selectedWorkspaceIDs.includes(workspace.id)}
									onCheckedChange={() => toggleWorkspace(workspace.id)}
								/>
								<bdi class="min-w-0 text-ui-start">{workspace.name}</bdi>
							</Label>
							{#if selectedWorkspaceIDs.includes(workspace.id)}
								<div class="min-w-0 ps-6">
									{#if accountLoadingByWorkspace[workspace.id]}
										<ProtectedIcon
											icon="loading"
											class="size-4 animate-spin motion-reduce:animate-none"
										/>
									{:else if accountErrorByWorkspace[workspace.id]}
										<InlineNotice
											tone="error"
											message={accountErrorByWorkspace[workspace.id]}
											class="my-2"
										>
											{#snippet actions()}
												<Button
													variant="outline"
													size="sm"
													onclick={() => void loadAccounts(workspace.id)}>{m.common_retry()}</Button
												>
											{/snippet}
										</InlineNotice>
									{/if}
									<Label class={choiceClass}>
										<Checkbox
											checked={allCurrentAccounts[workspace.id] === true}
											onCheckedChange={(checked) =>
												setAllCurrentAccounts(workspace.id, checked === true)}
										/>
										{m.oauth_authorize_all_current_accounts()}
									</Label>
									{#if !allCurrentAccounts[workspace.id]}
										{#each accountsByWorkspace[workspace.id] ?? [] as account (account.id)}
											<Label class={choiceClass}>
												<Checkbox
													checked={(selectedAccountIDs[workspace.id] ?? []).includes(account.id)}
													onCheckedChange={() => toggleAccount(workspace.id, account.id)}
												/>
												<SocialAccountAvatar
													name={account.account_username || getPlatformName(account.platform)}
													platform={account.platform}
													avatarUrl={account.account_avatar_url}
													size="sm"
												/>
												<span class="grid min-w-0 gap-0.5">
													<bdi class="text-ui-start"
														>{account.account_username || getPlatformName(account.platform)}</bdi
													>
													{#if account.account_username}
														<span class="text-xs text-muted-foreground"
															>{getPlatformName(account.platform)}</span
														>
													{/if}
												</span>
											</Label>
										{/each}
									{/if}
								</div>
							{/if}
						</div>
					{:else}
						<InlineNotice tone="warning" message={m.oauth_authorize_no_admin_workspaces()} />
					{/each}
				</div>
			{:else}
				<div class="space-y-2">
					<Label for="oauth-workspace-scope">{m.common_workspace_access()}</Label>
					<Select.Root
						type="single"
						value={oauthWorkspaceScope}
						onValueChange={(value) => value && (oauthWorkspaceScope = value)}
					>
						<Select.Trigger id="oauth-workspace-scope" class="w-full">
							<span class="min-w-0 truncate">{selectedOAuthWorkspaceScope.label}</span>
						</Select.Trigger>
						<Select.Content>
							{#each oauthWorkspaceOptions as option (option.value)}
								<Select.Item
									value={option.value}
									class="transition-colors duration-[160ms] ease-out motion-reduce:transition-none"
								>
									<div class="flex min-w-0 flex-col gap-0.5 text-start wrap-anywhere">
										<span>{option.label}</span>
										<span class="text-xs text-muted-foreground">{option.description}</span>
									</div>
								</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
			{/if}

			<div class="flex flex-col gap-2 sm:flex-row">
				<Button
					variant="focal"
					multiline
					class="w-full sm:order-last sm:flex-1"
					onclick={() => submit(true)}
					disabled={submitting ||
						externalRequestLoading ||
						!!requestError ||
						(isExternalApplication && selectedWorkspaceIDs.length === 0) ||
						(isExternalApplication && !externalAccountsReady) ||
						(!isExternalApplication &&
							oauthWorkspaceScope === 'current' &&
							!dependencies.workspace.currentWorkspace)}
				>
					{#if pendingDecision === true}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="security" class="h-4 w-4" />
					{/if}
					{pendingDecision === true ? m.oauth_authorize_authorizing() : m.oauth_authorize_approve()}
				</Button>
				<Button
					variant="outline"
					multiline
					class="w-full sm:flex-1"
					onclick={() => submit(false)}
					disabled={submitting || !canDeny}
				>
					{#if pendingDecision === false}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="close" class="h-4 w-4" />
					{/if}
					{pendingDecision === false ? m.oauth_authorize_denying() : m.common_deny()}
				</Button>
			</div>
		</div>
	{/if}
</StandaloneShell>
