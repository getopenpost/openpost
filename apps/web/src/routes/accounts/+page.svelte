<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy, untrack } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import { invalidateAccountMutationDependencies } from '#lib/query/accounts.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import type {
		AccountManagementContinuation,
		AccountManagementFeedback
	} from '#lib/account-management.ts';
	import {
		accountConnectionHref,
		clearAccountManagementContinuation,
		interpretAccountManagementURL,
		isZernioCallback,
		presentAccountManagementFeedback,
		rememberAccountManagementContinuation
	} from '#lib/account-management-route.ts';
	import AccountManagement from '#lib/components/account-management.svelte';
	import AccountFeatureSetupDialog from '#lib/components/account-feature-setup-dialog.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import {
		getSettingsInitialLoadPlan,
		provideSettingsInitialLoadBoundary
	} from '#lib/settings-initial-load.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	const authState = $derived($auth);
	// SvelteKit keeps page.url at the loaded URL during a shallow replacement.
	const accountsURL = () => page.shallow?.url ?? page.url;
	const isZernioReturn = $derived(isZernioCallback(accountsURL().searchParams));

	let accountFeedback = $state<AccountManagementFeedback | null>(null);
	/** Accounts that came back from their network, until someone chooses what they sync. */
	let featureSetup = $state.raw<{ workspaceId: string; accountIds: string[] } | null>(null);
	let handledAccountURL = '';
	let callback: AbortController | undefined;
	let callbackWorkspaceID = '';

	const accountLinks = {
		createWorkspaceHref: '/',
		billingHref: '/settings?tab=plan',
		mastodonCallbackHref: '/accounts/mastodon/callback',
		pixelfedCallbackHref: '/accounts/pixelfed/callback'
	};

	const settingsInitialLoadPlan = $derived(
		getSettingsInitialLoadPlan('accounts', {
			userID: authState.user?.id ?? '',
			workspaceID: workspaceCtx.currentWorkspace?.id ?? '',
			organizationID: workspaceCtx.currentWorkspace?.organization_id ?? '',
			preferredOrganizationID: isZernioReturn
				? ''
				: (accountsURL().searchParams.get('organization') ?? ''),
			canEditQueue: workspaceCtx.currentWorkspace?.can_edit ?? false
		})
	);
	const settingsInitialLoad = provideSettingsInitialLoadBoundary(() => settingsInitialLoadPlan);
	const accountsLoading = $derived(settingsInitialLoad.loading);

	$effect.pre(() => settingsInitialLoad.activate(settingsInitialLoadPlan));

	onDestroy(() => callback?.abort());

	function clearCallback() {
		callback?.abort();
		callback = undefined;
		featureSetup = null;
		accountFeedback = null;
	}

	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (callback && workspaceID !== callbackWorkspaceID) clearCallback();
	});

	// OAuth callbacks and deep links carry connection state in the URL. Read it
	// once per href, present its feedback, and clean the address bar.
	$effect(() => {
		const url = accountsURL();
		const href = `${url.pathname}${url.search}${url.hash}`;
		const actorID = authState.user?.id ?? '';
		if (!actorID) {
			clearCallback();
			handledAccountURL = '';
			return;
		}
		const handledKey = `${actorID}:${href}`;
		if (handledKey === handledAccountURL) return;
		clearCallback();
		handledAccountURL = handledKey;
		const controller = new AbortController();
		callback = controller;
		untrack(() => {
			callbackWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
			void initializeAccountsURL(new URL(url.href), actorID, controller.signal).catch(() => {
				if (!controller.signal.aborted)
					accountFeedback = { tone: 'error', message: m.accounts_load_failed() };
			});
		});
	});

	async function initializeAccountsURL(url: URL, actorID: string, signal: AbortSignal) {
		const interpreted = interpretAccountManagementURL(url);
		const identity = auth.captureIdentity();
		const cleanHref = interpreted.cleanHref;
		const isCurrentRequest = () => {
			const current = accountsURL();
			return (
				!signal.aborted &&
				auth.isIdentityCurrent(identity) &&
				!authState.sessionExpired &&
				`${current.pathname}${current.search}${current.hash}` === cleanHref
			);
		};
		accountFeedback = presentAccountManagementFeedback(interpreted.feedback);
		if (interpreted.cleanHref !== `${url.pathname}${url.search}${url.hash}`) {
			handledAccountURL = `${actorID}:${interpreted.cleanHref}`;
			await goto(resolveAppPath(interpreted.cleanHref), { shallow: true, replace: true });
		}
		if (!isCurrentRequest()) return;
		if (interpreted.zernioState !== undefined) {
			clearAccountManagementContinuation();
			if (interpreted.zernioState)
				await completeZernio(interpreted.zernioState, isCurrentRequest, signal);
			return;
		}
		const requestedWorkspaceID =
			interpreted.workspaceID ||
			(url.searchParams.has('account_id') ? (url.searchParams.get('workspace_id') ?? '') : '');
		try {
			if (requestedWorkspaceID && workspaceCtx.currentWorkspace?.id !== requestedWorkspaceID) {
				callbackWorkspaceID = requestedWorkspaceID;
				await workspaceCtx.initialize(requestedWorkspaceID, {
					selectionIsCurrent: isCurrentRequest
				});
			}
			if (!isCurrentRequest()) return;
			if (requestedWorkspaceID && workspaceCtx.currentWorkspace?.id !== requestedWorkspaceID) {
				accountFeedback = {
					tone: 'error',
					message: m.accounts_mastodon_callback_workspace_missing()
				};
				return;
			}
			askWhatToSync(interpreted.setupAccountIDs ?? []);
		} catch {
			if (isCurrentRequest())
				accountFeedback = { tone: 'error', message: m.workspace_load_failed() };
		}
	}

	function askWhatToSync(accountIds: string[]) {
		const workspace = workspaceCtx.currentWorkspace;
		if (accountIds.length > 0 && workspace?.can_edit)
			featureSetup = { workspaceId: workspace.id, accountIds };
	}

	function waitForRetry(delay: number, signal: AbortSignal) {
		return new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener('abort', finish);
				resolve();
			};
			const timer = setTimeout(finish, delay);
			signal.addEventListener('abort', finish, { once: true });
		});
	}

	async function completeZernio(state: string, isCurrent: () => boolean, signal: AbortSignal) {
		accountFeedback = { tone: 'info', message: m.accounts_callback_finishing() };
		try {
			for (let attempt = 0; attempt < 3; attempt++) {
				if (attempt) await waitForRetry(1000 * attempt, signal);
				if (!isCurrent()) return;
				const { data, error, response } = await client.POST('/accounts/zernio/complete', {
					body: { state },
					cache: 'no-store',
					signal
				});
				if (!isCurrent()) return;
				if (response.status === 409 && error?.code === 'zernio_pending') continue;
				if (error?.code === 'social_account_limit') {
					accountFeedback = {
						tone: 'error',
						message: toUserMessage(error, m.accounts_oauth_account_save_failed())
					};
					return;
				}
				if (error || !data?.workspace_id || !data.account_ids?.length) throw new Error();
				const workspaceID = data.workspace_id;
				await invalidateAccountMutationDependencies(queryClient, workspaceID);
				if (!isCurrent()) return;
				if (workspaceCtx.currentWorkspace?.id !== workspaceID) {
					callbackWorkspaceID = workspaceID;
					await workspaceCtx.initialize(workspaceID, { selectionIsCurrent: isCurrent });
				}
				if (!isCurrent()) return;
				if (workspaceCtx.currentWorkspace?.id !== workspaceID) throw new Error();
				ui.refreshWorkspaceSetup();
				accountFeedback = { tone: 'success', message: m.accounts_zernio_connect_success() };
				if (data.open_fresh_composer) {
					await goto(resolveAppPath(accountConnectionHref(data)), { replace: true });
				} else askWhatToSync(data.account_ids);
				return;
			}
			let retried = false;
			accountFeedback = {
				tone: 'warning',
				message: m.accounts_zernio_connect_pending(),
				retry: () => {
					if (retried || !isCurrent()) return;
					retried = true;
					void completeZernio(state, isCurrent, signal);
				}
			};
		} catch {
			if (isCurrent())
				accountFeedback = { tone: 'error', message: m.accounts_zernio_connect_failed() };
		}
	}

	function continueAccountConnection(continuation: AccountManagementContinuation) {
		rememberAccountManagementContinuation(continuation);
		if (continuation.kind === 'external-oauth') {
			navigateTo(continuation.url);
			return;
		}
		void goto(resolveAppPath(continuation.href));
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.accounts_page_title())}</title>
</svelte:head>

<PageContainer
	title={m.common_accounts()}
	loading={accountsLoading}
	loadingMessage={m.common_loading()}
	loadingLayout="sections"
	mountWhileLoading
>
	<AccountManagement
		accountId={isZernioReturn ? '' : (accountsURL().searchParams.get('account_id') ?? '')}
		workspace={workspaceCtx.currentWorkspace}
		workspaces={workspaceCtx.workspaces}
		links={accountLinks}
		feedback={accountFeedback}
		onFeedbackDismiss={() => (accountFeedback = null)}
		onContinue={continueAccountConnection}
		onAccountsChanged={() => ui.refreshWorkspaceSetup()}
	/>
	{#if featureSetup && featureSetup.workspaceId === workspaceCtx.currentWorkspace?.id && workspaceCtx.currentWorkspace.can_edit}
		<AccountFeatureSetupDialog {...featureSetup} onDone={() => (featureSetup = null)} />
	{/if}
</PageContainer>
