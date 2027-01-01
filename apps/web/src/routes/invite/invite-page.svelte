<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page, type ReadonlyURL } from '$app/state';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import WorkStyleChoice from '#lib/components/work-style-choice.svelte';
	import { client } from '#lib/api/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { get } from 'svelte/store';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		workspaceInvitationAcceptanceCachePlan,
		workspaceInvitationRefreshCachePlan
	} from '@openpost/query-catalog';
	import { executeQueryCachePlan } from '#lib/query/cache-plan.ts';
	import { queryClient } from '#lib/query/client.ts';
	import type { QueryClient } from '@tanstack/svelte-query';
	import { apiProblem, errorStatus, toUserMessage } from '#lib/errors.ts';
	import {
		acceptInvitationOnce,
		hasStartedInvitationAcceptance,
		invitationRoleLabel,
		loadInvitationPreview,
		loadInvitationPreviewByID,
		type InvitationPreview
	} from '#lib/invitations.ts';
	import { m } from '#lib/paraglide/messages.js';

	type InviteAuthStore = Pick<
		typeof auth,
		'subscribe' | 'captureUserProjection' | 'projectBootstrap' | 'logout'
	>;
	type InviteWorkspace = Pick<typeof workspaceCtx, 'loadWorkspaces' | 'workspaces'>;

	interface InviteDependencies {
		page: { url: ReadonlyURL };
		auth: InviteAuthStore;
		workspace: InviteWorkspace;
		get: typeof client.GET;
		post: typeof client.POST;
		navigate: typeof goto;
		cache: QueryClient;
	}

	interface AcceptedInvitation {
		workspace_id: string;
		workspace_name: string;
		role: string;
	}

	interface AcceptedWorkspaceRefreshContext {
		workspaceID: string;
		actorID: string;
		acceptanceRequestSequence: number;
		invitationKey: string;
	}

	type InvitationTarget = { kind: 'id'; value: string } | { kind: 'token'; value: string };

	const defaultDependencies: InviteDependencies = {
		page,
		auth,
		workspace: workspaceCtx,
		get: client.GET,
		post: client.POST,
		navigate: goto,
		cache: queryClient
	};
	let { dependencies = defaultDependencies }: { dependencies?: InviteDependencies } = $props();
	let authStore = $derived(dependencies.auth);

	let authState = $derived($authStore);
	let token = $derived(dependencies.page.url.searchParams.get('token') ?? '');
	let invitationID = $derived(dependencies.page.url.searchParams.get('id') ?? '');
	// Preview and acceptance always resolve the same target, so combining both
	// parameters can never preview one invitation and accept another.
	let target = $derived<InvitationTarget | null>(
		invitationID
			? { kind: 'id', value: invitationID }
			: token
				? { kind: 'token', value: token }
				: null
	);
	let invitationKey = $derived(target ? `${target.kind}:${target.value}` : '');
	let invitePath = $derived(
		target?.kind === 'id'
			? `/invite?id=${encodeURIComponent(target.value)}`
			: `/invite?token=${encodeURIComponent(target?.value ?? '')}`
	);
	let actorID = $derived(authState.isAuthenticated ? (authState.user?.id ?? '') : '');
	let scopeKey = $derived(`${invitationKey}\u0000${actorID}`);
	let previewLookupKey = $derived(
		!target
			? ''
			: target.kind === 'id'
				? actorID
					? `id:${target.value}:${actorID}`
					: ''
				: `token:${target.value}`
	);

	let loading = $state(false);
	let accepted = $state.raw<AcceptedInvitation | null>(null);
	let error = $state('');
	/** The server refused this invitation for good; asking again cannot change that. */
	let invitationRefused = $state(false);
	let previewFailed = $state(false);
	let previewForbidden = $state(false);
	let preview = $state.raw<InvitationPreview | null>(null);
	let loadedPreviewKey = $state('');
	let previewLoaded = $state(false);
	let activeScopeKey = '';
	// An approver joins to connect the accounts they own, not to browse the
	// workspace, so the acceptance screen offers that directly.
	let isApproverRole = $derived(accepted?.role === 'approver');
	let workspaceRefreshError = $state('');
	let workspaceRefreshPending = $state(false);
	let acceptedWorkspaceRefreshContext = $state.raw<AcceptedWorkspaceRefreshContext | null>(null);
	let invitationRequestSequence = 0;
	let workspaceRefreshRequestSequence = 0;
	let previewRequestSequence = 0;

	const signedOut = $derived(!authState.isLoading && !authState.isAuthenticated);
	const emailMismatch = $derived(
		Boolean(
			preview &&
			preview.status === 'pending' &&
			authState.user?.email &&
			preview.email.toLowerCase() !== authState.user.email.toLowerCase()
		)
	);
	const invitationClosed = $derived(Boolean(preview && preview.status !== 'pending' && !accepted));
	const readyToConfirm = $derived(
		Boolean(
			!signedOut &&
			preview &&
			preview.status === 'pending' &&
			!emailMismatch &&
			!previewForbidden &&
			!accepted &&
			!invitationRefused
		)
	);
	const pageLoading = $derived(
		authState.isLoading ||
			(target !== null &&
				!(signedOut && target.kind === 'id') &&
				!previewLoaded &&
				!accepted &&
				!error &&
				!loading) ||
			(loading && !readyToConfirm)
	);

	onDestroy(() => {
		invitationRequestSequence += 1;
		workspaceRefreshRequestSequence += 1;
		previewRequestSequence += 1;
		acceptedWorkspaceRefreshContext = null;
	});

	function authHref(path: '/login' | '/register') {
		return resolveAppPath(`${path}?redirect=${encodeURIComponent(invitePath)}`);
	}

	function resetScopeState() {
		invitationRequestSequence += 1;
		workspaceRefreshRequestSequence += 1;
		loading = false;
		accepted = null;
		error = '';
		invitationRefused = false;
		workspaceRefreshError = '';
		workspaceRefreshPending = false;
		acceptedWorkspaceRefreshContext = null;
	}

	async function invalidateAcceptedWorkspaceDependencies(targetWorkspaceID: string) {
		await executeQueryCachePlan(
			dependencies.cache,
			workspaceInvitationAcceptanceCachePlan(targetWorkspaceID)
		);
	}

	async function refreshAcceptedWorkspace(context: AcceptedWorkspaceRefreshContext) {
		const {
			workspaceID: targetWorkspaceID,
			actorID: targetActorID,
			acceptanceRequestSequence
		} = context;
		if (!targetWorkspaceID || !targetActorID || get(authStore).user?.id !== targetActorID) return;
		const refreshRequestSequence = ++workspaceRefreshRequestSequence;
		const isSameActor = () => get(authStore).user?.id === targetActorID;
		const isCurrentRequest = () =>
			refreshRequestSequence === workspaceRefreshRequestSequence &&
			acceptanceRequestSequence === invitationRequestSequence &&
			acceptedWorkspaceRefreshContext === context &&
			isSameActor() &&
			invitationKey === context.invitationKey;
		if (isCurrentRequest()) {
			workspaceRefreshPending = true;
			workspaceRefreshError = '';
		}
		try {
			const projection = dependencies.auth.captureUserProjection(targetActorID);
			if (!projection) return;
			const bootstrap = await dependencies.workspace.loadWorkspaces(targetWorkspaceID, {
				selectionIsCurrent: isCurrentRequest
			});
			if (!isSameActor()) return;
			if (!dependencies.auth.projectBootstrap(bootstrap, projection)) return;
			if (!isSameActor()) return;
			const organizationID =
				dependencies.workspace.workspaces.find((workspace) => workspace.id === targetWorkspaceID)
					?.organization_id ?? '';
			await executeQueryCachePlan(
				dependencies.cache,
				workspaceInvitationRefreshCachePlan(targetWorkspaceID, organizationID)
			);
		} catch (e) {
			if (isCurrentRequest()) {
				console.error('Failed to refresh workspaces after accepting invitation:', e);
				workspaceRefreshError = m.invite_workspace_refresh_failed();
			}
		} finally {
			if (isCurrentRequest()) workspaceRefreshPending = false;
		}
	}

	async function sendAcceptance(activeTarget: InvitationTarget): Promise<AcceptedInvitation> {
		const response =
			activeTarget.kind === 'id'
				? await dependencies.post('/workspace-invitations/{id}/accept', {
						params: { path: { id: activeTarget.value } }
					})
				: await dependencies.post('/workspace-invitations/accept', {
						body: { token: activeTarget.value }
					});
		const { data, error: apiError } = response;
		if (apiError || !data) throw apiProblem(response);
		return data;
	}

	async function acceptInvitation() {
		const activeTarget = target;
		const key = invitationKey;
		const currentActorID = actorID;
		if (!activeTarget || !key || !currentActorID || loading) return;
		const requestSequence = ++invitationRequestSequence;
		const isCurrentRequest = () =>
			requestSequence === invitationRequestSequence &&
			get(authStore).user?.id === currentActorID &&
			invitationKey === key;
		const isSameActor = () => get(authStore).user?.id === currentActorID;
		workspaceRefreshRequestSequence++;
		acceptedWorkspaceRefreshContext = null;
		loading = true;
		accepted = null;
		error = '';
		invitationRefused = false;
		workspaceRefreshError = '';
		workspaceRefreshPending = false;
		try {
			const data = await acceptInvitationOnce(`${currentActorID}\u0000${key}`, () =>
				sendAcceptance(activeTarget)
			);
			if (!isSameActor()) return;
			const refreshContext: AcceptedWorkspaceRefreshContext = {
				workspaceID: data.workspace_id,
				actorID: currentActorID,
				acceptanceRequestSequence: requestSequence,
				invitationKey: key
			};
			acceptedWorkspaceRefreshContext = refreshContext;
			await invalidateAcceptedWorkspaceDependencies(data.workspace_id);
			if (!isSameActor()) return;
			await refreshAcceptedWorkspace(refreshContext);
			if (!isCurrentRequest()) return;
			accepted = data;
		} catch (cause) {
			if (!isCurrentRequest()) return;
			acceptedWorkspaceRefreshContext = null;
			accepted = null;
			invitationRefused = [400, 403, 404, 409, 410].includes(errorStatus(cause) ?? 0);
			error =
				errorStatus(cause) === 404 || errorStatus(cause) === 410
					? m.invite_link_invalid()
					: toUserMessage(cause, m.invite_accept_failed());
		} finally {
			if (isCurrentRequest()) loading = false;
		}
	}

	async function loadPreview(activeTarget: InvitationTarget, lookupKey: string) {
		const requestSequence = ++previewRequestSequence;
		loadedPreviewKey = lookupKey;
		previewLoaded = false;
		previewFailed = false;
		previewForbidden = false;
		preview = null;
		try {
			if (activeTarget.kind === 'id') {
				const result = await loadInvitationPreviewByID(activeTarget.value, dependencies.get);
				if (requestSequence !== previewRequestSequence) return;
				if (result.kind === 'ok') preview = result.preview;
				else if (result.kind === 'forbidden') previewForbidden = true;
			} else {
				const result = await loadInvitationPreview(activeTarget.value, dependencies.get);
				if (requestSequence !== previewRequestSequence) return;
				preview = result;
			}
		} catch {
			if (requestSequence !== previewRequestSequence) return;
			preview = null;
			previewFailed = true;
		} finally {
			if (requestSequence === previewRequestSequence) previewLoaded = true;
		}
	}

	function retryPreview() {
		if (!target || !previewLookupKey) return;
		void loadPreview(target, previewLookupKey);
	}

	async function useAnotherAccount() {
		await dependencies.auth.logout();
		void dependencies.navigate(authHref('/login'));
	}

	$effect(() => {
		if (activeScopeKey !== scopeKey) {
			activeScopeKey = scopeKey;
			resetScopeState();
		}
	});

	$effect(() => {
		if (authState.isLoading) return;

		if (!target) {
			resetScopeState();
			error = m.invite_missing_token();
			return;
		}

		if (!authState.isAuthenticated) {
			acceptedWorkspaceRefreshContext = null;
			// Notification links carry an ID that only works signed in.
			if (target.kind === 'id') {
				dependencies.navigate(authHref('/login'));
				return;
			}
			if (previewLookupKey && loadedPreviewKey !== previewLookupKey) {
				void loadPreview(target, previewLookupKey);
			}
			return;
		}

		// If the user already clicked Join in this tab and the page remounted while
		// the workspace list refreshed, finish that in-flight acceptance without
		// starting a new request.
		if (
			actorID &&
			hasStartedInvitationAcceptance(`${actorID}\u0000${invitationKey}`) &&
			!accepted &&
			!loading &&
			!error
		) {
			void acceptInvitation();
			return;
		}

		if (previewLookupKey && loadedPreviewKey !== previewLookupKey) {
			void loadPreview(target, previewLookupKey);
		}
	});

	const heading = $derived.by(() => {
		if (accepted) return m.invite_joined_heading({ workspace: accepted.workspace_name });
		if (preview?.status === 'pending') {
			return m.invite_landing_heading({ workspace: preview.workspace_name });
		}
		if (preview && preview.status !== 'accepted') return preview.workspace_name;
		return m.common_workspace_invitation();
	});
	const description = $derived.by(() => {
		if (accepted) {
			return m.invite_joined_description({ role: invitationRoleLabel(accepted.role) });
		}
		if (preview?.status === 'accepted') {
			return m.invite_already_accepted({ workspace: preview.workspace_name });
		}
		if (invitationClosed && preview) {
			return preview.inviter_name
				? m.invite_no_longer_valid({ inviter: preview.inviter_name })
				: m.invite_link_invalid();
		}
		if (signedOut && target?.kind === 'id') return m.invite_description();
	});
</script>

<svelte:head>
	<title>{appBranding.title(m.invite_title())}</title>
</svelte:head>

{#snippet detail(label: string, value: string)}
	<div class="flex flex-wrap items-baseline justify-between gap-x-3">
		<dt class="text-muted-foreground">{label}</dt>
		<dd class="font-medium"><bdi>{value}</bdi></dd>
	</div>
{/snippet}

{#snippet returnHome()}
	<Button variant="focal" class="w-full" href={resolve('/')}>{m.auth_account_deleted_home()}</Button
	>
{/snippet}

{#snippet retryWorkspaceRefresh()}
	<Button
		class="w-full"
		onclick={() =>
			acceptedWorkspaceRefreshContext &&
			void refreshAcceptedWorkspace(acceptedWorkspaceRefreshContext)}
		disabled={workspaceRefreshPending || !acceptedWorkspaceRefreshContext}
	>
		{m.common_retry()}
	</Button>
{/snippet}

<StandaloneShell
	title={heading}
	{description}
	class="wrap-anywhere"
	logoHref="/"
	loading={pageLoading}
	loadingLabel={loading ? m.invite_accepting() : m.invite_checking()}
>
	{#if error && !readyToConfirm}
		<div data-testid="invite-error" class="space-y-4">
			<InlineNotice tone="error" message={error} />
			{#if invitationKey && !invitationRefused}
				<Button
					variant="focal"
					class="w-full"
					onclick={() => void acceptInvitation()}
					disabled={loading}
				>
					{m.common_retry()}
				</Button>
			{:else}
				{@render returnHome()}
			{/if}
		</div>
	{:else if previewFailed && !accepted}
		<div class="space-y-4">
			<InlineNotice
				tone="error"
				message={m.error_with_reason({
					context: m.invite_check_failed(),
					reason: m.error_reason_network()
				})}
			/>
			<Button variant="focal" class="w-full" onclick={retryPreview}>
				{m.common_retry()}
			</Button>
		</div>
	{:else if previewForbidden && !accepted}
		<div class="space-y-4">
			<InlineNotice
				tone="warning"
				message={m.invite_account_mismatch({ current: authState.user?.email ?? '' })}
			/>
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<Button
					variant="focal"
					multiline
					class="sm:order-last"
					onclick={() => void useAnotherAccount()}
				>
					{m.session_expired_other_account()}
				</Button>
				<Button variant="outline" multiline href={resolve('/')}>
					{m.invite_not_now()}
				</Button>
			</div>
		</div>
	{:else if target && previewLoaded && !preview && !accepted}
		<div class="space-y-4">
			<InlineNotice tone="error" message={m.invite_link_invalid()} />
			{@render returnHome()}
		</div>
	{:else if invitationClosed && preview}
		{#if preview.status === 'accepted' && signedOut}
			<Button variant="focal" class="w-full" href={authHref('/login')}>{m.common_sign_in()}</Button>
		{:else}
			{@render returnHome()}
		{/if}
	{:else if emailMismatch && preview}
		<div class="space-y-4">
			<InlineNotice
				tone="warning"
				message={m.invite_email_mismatch({
					email: preview.email,
					current: authState.user?.email ?? ''
				})}
			/>
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<Button
					variant="focal"
					multiline
					class="sm:order-last"
					onclick={() => void useAnotherAccount()}
				>
					{m.session_expired_other_account()}
				</Button>
				<Button variant="outline" multiline href={resolve('/')}>
					{m.invite_not_now()}
				</Button>
			</div>
		</div>
	{:else if readyToConfirm && preview}
		<div class="space-y-5">
			<dl class="space-y-2 text-sm">
				{#if preview.inviter_name}
					{@render detail(m.invite_invited_by(), preview.inviter_name)}
				{/if}
				{@render detail(m.common_email(), preview.email)}
				{@render detail(m.settings_role(), invitationRoleLabel(preview.role))}
			</dl>
			{#if error}
				<div data-testid="invite-error">
					<InlineNotice tone="error" message={error} />
				</div>
			{/if}
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<Button
					variant="focal"
					multiline
					class="gap-2 sm:order-last"
					disabled={loading}
					onclick={() => void acceptInvitation()}
				>
					{#if loading}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{loading ? m.invite_accepting() : m.invite_join_workspace()}
				</Button>
				<Button variant="outline" multiline href={resolve('/')}>
					{m.invite_not_now()}
				</Button>
			</div>
		</div>
	{:else if signedOut && preview}
		<dl class="mb-5 space-y-2 text-sm">
			{#if preview.inviter_name}
				{@render detail(m.invite_invited_by(), preview.inviter_name)}
			{/if}
			{@render detail(m.common_email(), preview.email)}
			{@render detail(m.settings_role(), invitationRoleLabel(preview.role))}
		</dl>
		<Button variant="focal" multiline class="w-full" href={authHref('/register')}
			>{m.common_create_account()}</Button
		>
		<div
			class="mt-2 flex flex-wrap items-center justify-center gap-x-1 text-sm text-muted-foreground"
		>
			{m.auth_register_have_account()}
			<Button variant="link" class="px-1" href={authHref('/login')}>{m.common_sign_in()}</Button>
		</div>
	{:else if accepted}
		<div class="space-y-5">
			{#if workspaceRefreshError}
				<div data-testid="invite-workspace-refresh-error" class="space-y-4">
					<InlineNotice tone="error" message={workspaceRefreshError} />
					{@render retryWorkspaceRefresh()}
				</div>
			{:else if workspaceRefreshPending}
				<p class="text-sm text-muted-foreground" role="status">
					{m.invite_refreshing_workspaces()}
				</p>
			{:else if isApproverRole}
				<!-- The point of an approver is to connect the accounts they own and
				     decide what goes out. Land them where that happens. -->

				<Button variant="focal" class="w-full" href={resolve('settings?tab=accounts')}
					>{m.invite_connect_accounts()}</Button
				>
			{:else}
				<WorkStyleChoice />
				<Button variant="focal" class="w-full" href={resolve('/')}>
					{m.invite_open_workspace()}
				</Button>
			{/if}
		</div>
	{/if}
</StandaloneShell>
