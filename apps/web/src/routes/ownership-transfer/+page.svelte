<script lang="ts">
	import { page } from '$app/state';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { auth } from '#lib/stores/auth.ts';
	import { getAbortSignal } from 'svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import {
		isBillingStatusQueryKey,
		isWorkspaceSetupQueryKey,
		organizationQueryKeys
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { apiProblem, errorStatus, toUserMessage } from '#lib/errors.ts';
	import { formatRecordTime } from '#lib/relative-time.ts';
	type Transfer = components['schemas']['OwnershipTransferResponse'];
	const initializing = $derived($auth.isLoading);
	const actorID = $derived($auth.isAuthenticated ? $auth.user?.id : undefined);
	const transferID = $derived(page.url.searchParams.get('id') ?? '');
	let transfer = $state.raw<Transfer | null>(null),
		loading = $state(true),
		busy = $state<'accept' | 'decline' | ''>(''),
		/** The link can never work again: incomplete, expired, answered, or for someone else. */
		linkEnded = $state(false),
		error = $state(''),
		outcome = $state<'accepted' | 'declined' | ''>(''),
		linkSignal: AbortSignal;

	$effect(() => {
		linkSignal = getAbortSignal();
		resetTransferState();
		if (initializing) return;
		if (transferID && !actorID) {
			const destination = '/ownership-transfer?' + new URLSearchParams({ id: transferID });
			void goto(resolveAppPath('/login?redirect=' + encodeURIComponent(destination)));
			return;
		}
		void load(linkSignal);
	});
	function resetTransferState() {
		loading = true;
		error = '';
		transfer = null;
		outcome = '';
		busy = '';
		linkEnded = false;
	}
	function endedStatus(cause: unknown) {
		return [400, 403, 404, 409, 410, 422].includes(errorStatus(cause) ?? 0);
	}
	async function load(signal: AbortSignal) {
		loading = true;
		error = '';
		if (!transferID) {
			loading = false;
			error = m.ownership_transfer_missing();
			linkEnded = true;
			return;
		}
		try {
			const result = await client.GET('/organization-ownership-transfers/resolve', {
				params: { query: { id: transferID } },
				signal
			});
			if (result.error || !result.data) throw apiProblem(result);
			if (!signal.aborted) transfer = result.data;
		} catch (cause) {
			if (signal.aborted) return;
			linkEnded = endedStatus(cause);
			error = linkEnded
				? m.ownership_transfer_load_failed()
				: toUserMessage(cause, m.ownership_transfer_check_failed());
		} finally {
			if (!signal.aborted) loading = false;
		}
	}
	async function complete(action: 'accept' | 'decline') {
		if (busy || outcome || !transfer || !actorID || linkSignal.aborted) return;
		const signal = linkSignal;
		const identity = auth.captureIdentity();
		const resolvedOrganizationID = transfer.organization_id;
		busy = action;
		error = '';
		const send = async () => {
			const result =
				action === 'accept'
					? await client.POST('/organization-ownership-transfers/accept', {
							body: { id: transferID }
						})
					: await client.POST('/organization-ownership-transfers/decline', {
							body: { id: transferID }
						});
			if (result.error || !result.data) throw apiProblem(result);
			return result.data;
		};
		let completed: Transfer;
		try {
			completed = await send();
		} catch (cause) {
			if (!signal.aborted) {
				busy = '';
				linkEnded = endedStatus(cause);
				if (linkEnded) transfer = null;
				error = linkEnded
					? m.ownership_transfer_load_failed()
					: toUserMessage(cause, m.ownership_transfer_action_failed());
			}
			return;
		}
		if (!auth.isIdentityCurrent(identity)) return;
		if (!signal.aborted) {
			busy = '';
			transfer = completed;
			outcome = action === 'accept' ? 'accepted' : 'declined';
		}
		// The decision is final even when a background refresh fails.
		refreshOrganization(completed.organization_id || resolvedOrganizationID, action);
	}

	function refreshOrganization(organizationID: string, action: 'accept' | 'decline') {
		const invalidations = [
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.all(),
				exact: true
			}),
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
			})
		];
		if (action === 'accept') {
			invalidations.push(
				queryClient.invalidateQueries({
					predicate: (query) => isBillingStatusQueryKey(query.queryKey)
				}),
				queryClient.invalidateQueries({
					predicate: (query) => isWorkspaceSetupQueryKey(query.queryKey)
				})
			);
		}
		if (organizationID) {
			invalidations.push(
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.detailRoot(organizationID)
				}),
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.ownershipTransfer(organizationID),
					exact: true
				}),
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.auditRoot(organizationID)
				})
			);
		}
		void Promise.allSettled(invalidations);
	}
</script>

{#snippet transferIcon()}
	{#if outcome === 'accepted'}
		<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
	{:else}
		<ThemeIcon role="key" class="size-6" />
	{/if}
{/snippet}

{#snippet returnHome()}
	<Button variant="focal" multiline class="w-full" href={resolve('/')}>
		{m.auth_account_deleted_home()}
	</Button>
{/snippet}

<svelte:head>
	<title>{appBranding.title(m.ownership_transfer_title())}</title>
</svelte:head>
<StandaloneShell
	title={outcome === 'accepted' && transfer
		? m.ownership_transfer_accepted_title({ organization: transfer.organization_name })
		: outcome === 'declined'
			? m.ownership_transfer_declined_title()
			: m.ownership_transfer_title()}
	description={outcome === 'accepted'
		? m.ownership_transfer_accepted()
		: outcome === 'declined'
			? m.ownership_transfer_declined()
			: transfer
				? m.ownership_transfer_prompt({
						owner: transfer.prior_owner_email,
						organization: transfer.organization_name
					})
				: undefined}
	icon={transferIcon}
	{loading}
	loadingLabel={m.common_loading()}
>
	<div class="space-y-4">
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{#if outcome || linkEnded}
			{@render returnHome()}
		{:else if transfer}
			<p class="text-center text-sm text-muted-foreground">
				{m.settings_expires()}
				{formatRecordTime(transfer.expires_at)}
			</p>
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<Button
					variant="focal"
					multiline
					class="gap-2 sm:order-last"
					disabled={Boolean(busy)}
					onclick={() => void complete('accept')}
				>
					{#if busy === 'accept'}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{m.ownership_transfer_accept()}
				</Button>
				<Button
					variant="outline"
					multiline
					class="gap-2"
					disabled={Boolean(busy)}
					onclick={() => void complete('decline')}
				>
					{#if busy === 'decline'}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{m.common_decline()}
				</Button>
			</div>
		{:else}
			<Button variant="focal" class="w-full" onclick={() => void load(linkSignal)}>
				{m.common_retry()}
			</Button>
		{/if}
	</div>
</StandaloneShell>
