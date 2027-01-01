<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page, type ReadonlyURL } from '$app/state';
	import type { Readable } from 'svelte/store';
	import { Button } from '@openpost/ui/components/button';
	import { Badge } from '@openpost/ui/components/badge';
	import * as Select from '@openpost/ui/components/select';
	import { Label } from '@openpost/ui/components/label';
	import { Input } from '@openpost/ui/components/input';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, errorStatus, toUserMessage } from '#lib/errors.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { normalizeUserCode } from './user-code.ts';

	type CLIAuthSession = {
		client_name: string;
		client_version?: string;
		client_os?: string;
		requested_scopes?: string;
		expires_at?: string;
	};

	interface CLIAuthorizationAuthState {
		user: { id: string } | null;
		isLoading: boolean;
		isAuthenticated: boolean;
	}

	interface CLIAuthorizeDependencies {
		page: { url: ReadonlyURL };
		auth: Readable<CLIAuthorizationAuthState>;
		workspace: {
			currentWorkspace: { id: string; name: string } | null;
			workspaces: Array<{ id: string; name: string }>;
		};
		get: typeof client.GET;
		post: typeof client.POST;
		navigate: typeof goto;
	}

	const defaultDependencies: CLIAuthorizeDependencies = {
		page,
		auth,
		workspace: workspaceCtx,
		get: client.GET,
		post: client.POST,
		navigate: goto
	};

	let { dependencies = defaultDependencies }: { dependencies?: CLIAuthorizeDependencies } =
		$props();
	let authStore = $derived(dependencies.auth);

	let authState = $derived($authStore);
	let rawURLCode = $derived(dependencies.page.url.searchParams.get('user_code') ?? '');
	let urlCode = $derived(normalizeUserCode(rawURLCode));
	let session = $state<CLIAuthSession | null>(null);
	let tokenName = $state('OpenPost');
	let selectedWorkspaceID = $state<string | null>(null);
	let error = $state('');
	let sessionLoadFailed = $state(false);
	/** The request was answered, expired, or never existed; only a new one can work. */
	let requestEnded = $state(false);
	let loading = $state(false);
	let submitting = $state(false);
	let completed = $state<'approved' | 'denied' | null>(null);
	let loadedUserCode = $state('');
	let pendingDecision = $state<'approved' | 'denied' | null>(null);
	let manualCodeInput = $state('');
	let manualCodeError = $state('');
	let manualCodeChecking = $state(false);
	let manualCodeField = $state<HTMLInputElement | null>(null);
	let lastURLCode: string | null = null;
	let activeUserCode = '';
	let requestedUserCode = '';
	let sessionRequestSequence = 0;
	let decisionRequestSequence = 0;

	const needsManualCode = $derived(
		!authState.isLoading &&
			(Boolean(authState.user) || authState.isAuthenticated) &&
			!urlCode &&
			!session &&
			!completed
	);
	const sessionPending = $derived(
		authState.isLoading || (Boolean(urlCode) && (loading || (!session && !error && !completed)))
	);

	const selectedWorkspaceLabel = $derived(
		selectedWorkspaceID
			? (dependencies.workspace.workspaces.find((workspace) => workspace.id === selectedWorkspaceID)
					?.name ?? m.common_current_workspace())
			: m.common_all_workspaces()
	);

	const approvalConsequence = $derived(
		selectedWorkspaceID
			? m.cli_authorize_consequence_workspace({ workspace: selectedWorkspaceLabel })
			: m.cli_authorize_consequence_all()
	);

	let scopes = $derived(
		(session?.requested_scopes ?? '')
			.split(/[,\s]+/)
			.map((scope) => scope.trim())
			.filter(Boolean)
	);

	function loginRedirect(code: string) {
		const destination = code
			? `/cli/authorize?user_code=${encodeURIComponent(code)}`
			: '/cli/authorize';
		return `/login?redirect=${encodeURIComponent(destination)}`;
	}

	function resetAuthorization(code: string) {
		activeUserCode = code;
		requestedUserCode = '';
		sessionRequestSequence += 1;
		decisionRequestSequence += 1;
		session = null;
		tokenName = 'OpenPost';
		selectedWorkspaceID = null;
		error = '';
		sessionLoadFailed = false;
		requestEnded = false;
		loading = false;
		submitting = false;
		completed = null;
		loadedUserCode = '';
		pendingDecision = null;
		manualCodeError = '';
		manualCodeChecking = false;
	}

	async function loadSession(code: string, source: 'url' | 'manual') {
		if (!code) return;
		if (source === 'url' && requestedUserCode === code) return;

		activeUserCode = code;
		requestedUserCode = code;
		const requestSequence = ++sessionRequestSequence;
		if (source === 'url') {
			loading = true;
			error = '';
			sessionLoadFailed = false;
			requestEnded = false;
		} else {
			manualCodeChecking = true;
			manualCodeError = '';
			error = '';
		}

		try {
			const result = await dependencies.get('/cli/auth/session', {
				params: { query: { user_code: code } }
			});

			if (result.error || !result.data) throw apiProblem(result);
			const data = result.data;
			if (
				requestSequence !== sessionRequestSequence ||
				activeUserCode !== code ||
				(source === 'url' && urlCode !== code)
			) {
				return;
			}

			session = data;
			tokenName = data.client_name.trim() || 'OpenPost';
			loadedUserCode = code;
		} catch (cause) {
			if (
				requestSequence !== sessionRequestSequence ||
				activeUserCode !== code ||
				(source === 'url' && urlCode !== code)
			) {
				return;
			}
			const ended = endedStatus(cause);
			if (source === 'manual') {
				requestedUserCode = '';
				manualCodeError = ended
					? m.cli_authorize_code_invalid()
					: toUserMessage(cause, m.cli_authorize_load_failed());
				manualCodeField?.focus();
			} else {
				requestEnded = ended;
				sessionLoadFailed = !ended;
				error = ended
					? m.cli_authorize_ended()
					: toUserMessage(cause, m.cli_authorize_load_failed());
			}
		} finally {
			if (requestSequence === sessionRequestSequence && activeUserCode === code) {
				loading = false;
				manualCodeChecking = false;
			}
		}
	}

	function endedStatus(cause: unknown) {
		return [400, 404, 409, 410, 422].includes(errorStatus(cause) ?? 0);
	}

	function systemName(os: string) {
		if (os === 'darwin') return 'macOS';
		if (os === 'ios') return 'iOS';
		return os.charAt(0).toUpperCase() + os.slice(1);
	}

	function retryLoadSession() {
		const code = urlCode;
		if (!code || code !== activeUserCode || loading) return;
		requestedUserCode = '';
		sessionRequestSequence += 1;
		void loadSession(code, 'url');
	}

	function submitManualCode(event: SubmitEvent) {
		event.preventDefault();
		if (manualCodeChecking) return;
		const normalized = normalizeUserCode(manualCodeInput);
		if (!normalized) {
			manualCodeError = m.cli_authorize_code_required();
			manualCodeField?.focus();
			return;
		}
		void loadSession(normalized, 'manual');
	}

	async function approve() {
		await submitDecision('approved');
	}

	async function deny() {
		await submitDecision('denied');
	}

	async function submitDecision(decision: 'approved' | 'denied') {
		const code = loadedUserCode;
		if (!session || !code || code !== activeUserCode) return;

		const requestSequence = ++decisionRequestSequence;
		submitting = true;
		pendingDecision = decision;
		error = '';
		sessionLoadFailed = false;

		try {
			const path = decision === 'approved' ? '/cli/auth/approve' : '/cli/auth/deny';
			const body =
				decision === 'approved'
					? {
							user_code: code,
							name: tokenName.trim() || session.client_name.trim() || 'OpenPost',
							workspace_id: selectedWorkspaceID ?? ''
						}
					: { user_code: code };
			const result = await dependencies.post(path, { body });

			if (result.error) throw apiProblem(result);
			if (requestSequence !== decisionRequestSequence || activeUserCode !== code) {
				return;
			}

			completed = decision;
		} catch (cause) {
			if (requestSequence !== decisionRequestSequence || activeUserCode !== code) {
				return;
			}
			requestEnded = errorStatus(cause) === 404 || errorStatus(cause) === 409;
			if (requestEnded) session = null;
			error = requestEnded
				? m.cli_authorize_ended()
				: toUserMessage(cause, m.cli_authorize_decision_failed());
		} finally {
			if (requestSequence === decisionRequestSequence && activeUserCode === code) {
				submitting = false;
				pendingDecision = null;
			}
		}
	}

	$effect(() => {
		if (selectedWorkspaceID === null && dependencies.workspace.currentWorkspace?.id) {
			selectedWorkspaceID = dependencies.workspace.currentWorkspace.id;
		}
	});

	$effect(() => {
		const code = urlCode;
		if (lastURLCode !== code) {
			lastURLCode = code;
			resetAuthorization(code);
		}
		if (authState.isLoading) return;

		if (!authState.user && !authState.isAuthenticated) {
			dependencies.navigate(resolveAppPath(loginRedirect(rawURLCode.trim())));
			return;
		}

		if (code) void loadSession(code, 'url');
	});
</script>

<svelte:head>
	<title>{appBranding.title(m.cli_authorize_title())}</title>
</svelte:head>

{#snippet clientIcon()}
	{#if completed === 'approved'}
		<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
	{:else if completed === 'denied'}
		<ThemeIcon role="close" class="size-6" />
	{:else if session?.client_os === 'android' || session?.client_os === 'ios'}
		<ThemeIcon role="devices" class="size-6" />
	{:else}
		<ThemeIcon role="code" class="size-6" />
	{/if}
{/snippet}

<StandaloneShell
	title={completed === 'approved'
		? m.cli_authorize_approved()
		: completed === 'denied'
			? m.cli_authorize_denied()
			: m.cli_authorize_heading()}
	description={completed
		? m.cli_authorize_close_tab()
		: session
			? m.cli_authorize_confirm_code_description()
			: needsManualCode
				? m.cli_authorize_enter_code_description()
				: undefined}
	icon={clientIcon}
	maxWidth="lg"
	loading={sessionPending}
	loadingLabel={m.cli_authorize_loading()}
>
	{#if error}
		<InlineNotice tone="error" message={error} class="mb-4" />
		{#if sessionLoadFailed}
			<Button variant="focal" class="w-full" disabled={loading} onclick={retryLoadSession}>
				{m.common_retry()}
			</Button>
		{:else if requestEnded}
			<Button variant="focal" class="w-full" href={resolve('/')}
				>{m.auth_account_deleted_home()}</Button
			>
		{/if}
	{/if}
	{#if completed === 'approved'}
		<div class="space-y-4">
			<p class="text-center text-sm/5 text-muted-foreground">
				{m.cli_authorize_manage_tokens_hint()}
			</p>
			<Button
				variant="outline"
				multiline
				class="w-full"
				href={resolveAppPath('/settings?tab=developer#api-tokens')}
			>
				{m.cli_authorize_manage_tokens_link()}
			</Button>
			<p class="sr-only" role="status">
				{m.cli_authorize_approved()}
				{m.cli_authorize_close_tab()}
			</p>
		</div>
	{:else if completed === 'denied'}
		<p class="sr-only" role="status">
			{m.cli_authorize_denied()}
			{m.cli_authorize_close_tab()}
		</p>
	{:else if session}
		<div class="space-y-5">
			<div
				class="rounded-lg border border-border bg-muted/40 px-3 py-3 text-center"
				data-testid="cli-authorize-code"
			>
				<p
					dir="ltr"
					class="font-mono text-[clamp(1.375rem,6vw,1.875rem)] leading-tight font-semibold tracking-[0.14em] break-all text-foreground tabular-nums select-all"
				>
					<span class="sr-only">{m.cli_authorize_code_label()}: </span>{loadedUserCode}
				</p>
			</div>

			<div class="rounded-md bg-muted/50 px-3 py-2.5 wrap-anywhere">
				<p class="text-xs text-muted-foreground">{m.cli_authorize_device_self_name()}</p>
				<bdi class="mt-0.5 block text-ui-start text-sm font-medium">{session.client_name}</bdi>
				{#if session.client_version || session.client_os}
					<p class="mt-0.5 text-xs text-muted-foreground">
						{[session.client_version, systemName(session.client_os ?? '')]
							.filter(Boolean)
							.join(' · ')}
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
						<li><Badge>{m.cli_authorize_default_scope()}</Badge></li>
					{/each}
				</ul>
			</div>

			<div class="space-y-2">
				<Label for="token-name">{m.cli_authorize_token_name()}</Label>
				<Input id="token-name" bind:value={tokenName} autocomplete="off" maxlength={120} />
			</div>

			<div class="space-y-2">
				<Label for="cli-workspace-scope">{m.common_workspace_access()}</Label>
				<Select.Root
					type="single"
					value={selectedWorkspaceID || '__all__'}
					onValueChange={(value) => (selectedWorkspaceID = value === '__all__' ? '' : value)}
				>
					<Select.Trigger id="cli-workspace-scope" class="w-full">
						<bdi class="min-w-0 truncate text-ui-start">{selectedWorkspaceLabel}</bdi>
					</Select.Trigger>
					<Select.Content>
						{#each dependencies.workspace.workspaces as workspace (workspace.id)}
							<Select.Item
								value={workspace.id}
								class="transition-colors duration-[160ms] ease-out motion-reduce:transition-none"
								><bdi class="wrap-anywhere">{workspace.name}</bdi></Select.Item
							>
						{/each}
						<Select.Item
							value="__all__"
							class="transition-colors duration-[160ms] ease-out motion-reduce:transition-none"
							>{m.common_all_workspaces()}</Select.Item
						>
					</Select.Content>
				</Select.Root>
				<p class="text-sm/5 text-muted-foreground">
					{selectedWorkspaceID
						? m.cli_authorize_current_workspace_description()
						: m.cli_authorize_all_workspaces_description()}
				</p>
			</div>
			{#if selectedWorkspaceID === ''}
				<InlineNotice tone="warning" message={m.cli_authorize_all_workspaces_warning()} />
			{/if}

			<p class="text-sm/5 text-muted-foreground">{approvalConsequence}</p>

			<div class="grid gap-2 sm:grid-cols-2">
				<Button
					variant="focal"
					class="gap-2 sm:order-last"
					onclick={approve}
					disabled={submitting || selectedWorkspaceID === null}
				>
					{#if pendingDecision === 'approved'}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="security" class="h-4 w-4" />
					{/if}
					{m.cli_authorize_approve()}
				</Button>
				<Button variant="outline" class="gap-2" onclick={deny} disabled={submitting}>
					{#if pendingDecision === 'denied'}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="close" class="h-4 w-4" />
					{/if}
					{m.common_deny()}
				</Button>
			</div>
		</div>
	{:else if needsManualCode}
		<form class="space-y-4" onsubmit={submitManualCode} novalidate aria-busy={manualCodeChecking}>
			<div class="space-y-2">
				<Label for="cli-user-code">{m.cli_authorize_code_label()}</Label>
				<Input
					id="cli-user-code"
					bind:ref={manualCodeField}
					bind:value={manualCodeInput}
					oninput={() => {
						if (manualCodeError) manualCodeError = '';
					}}
					autocomplete="off"
					autocapitalize="characters"
					autocorrect="off"
					spellcheck={false}
					dir="ltr"
					placeholder="ABCD-EFGH"
					class="text-center font-mono text-base tracking-[0.14em]"
					aria-invalid={manualCodeError ? 'true' : undefined}
					aria-describedby={manualCodeError ? 'cli-user-code-error' : undefined}
					disabled={manualCodeChecking}
				/>
				<FieldFeedback
					id="cli-user-code-error"
					error={manualCodeError}
					touched={Boolean(manualCodeError)}
				/>
			</div>
			<Button type="submit" variant="focal" class="w-full gap-2" disabled={manualCodeChecking}>
				{#if manualCodeChecking}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{/if}
				{m.compose_ai_continue()}
			</Button>
		</form>
	{/if}
</StandaloneShell>
