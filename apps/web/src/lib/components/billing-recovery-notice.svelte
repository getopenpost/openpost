<script lang="ts">
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { client } from '#lib/api/client.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import {
		billingPortalBody,
		parseBillingRecoveryStatus,
		requiresBillingRecovery,
		type BillingRecoveryStatus
	} from '#lib/billing-recovery.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		billingQueryKeys,
		billingStatusQueryOptions,
		OpenPostQueryError
	} from '@openpost/query-catalog';
	import { billingQueryAPI, invalidateBillingDependencies } from '#lib/query/billing.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { auth } from '#lib/stores/auth.ts';

	interface Props {
		workspaceID: string;
	}

	let { workspaceID }: Props = $props();
	let recoveryBusy = $state(false);
	let recoveryError = $state('');
	let activeWorkspaceID = '';
	let recoveryRequestSequence = 0;
	let active = true;
	// A member without billing access gets no status, so stop asking until they return.
	let authorizationDenied = $state(false);
	let billingPortalReturnScope = $state<{
		workspaceID: string;
		organizationID: string;
	} | null>(null);

	onDestroy(() => {
		active = false;
		recoveryRequestSequence += 1;
	});
	const billingStatusQuery = createQuery(
		() => ({
			...billingStatusQueryOptions(billingQueryAPI, workspaceID),
			enabled: Boolean(workspaceID) && !authorizationDenied
		}),
		() => queryClient
	);
	const status = $derived.by<BillingRecoveryStatus | null>(() => {
		const parsed =
			!authorizationDenied && billingStatusQuery.data
				? parseBillingRecoveryStatus(billingStatusQuery.data)
				: null;
		return parsed?.workspace_id === workspaceID ? parsed : null;
	});

	const recoveryDate = $derived(formatRecoveryDate(status?.past_due_since));

	$effect(() => {
		if (workspaceID !== activeWorkspaceID) {
			activeWorkspaceID = workspaceID;
			authorizationDenied = false;
			recoveryRequestSequence += 1;
			recoveryBusy = false;
			recoveryError = '';
		}
		if (status && status.status.toLowerCase() !== 'past_due') recoveryError = '';
	});

	$effect(() => {
		const cause = billingStatusQuery.error;
		if (!(cause instanceof OpenPostQueryError) || (cause.status !== 401 && cause.status !== 403))
			return;
		authorizationDenied = true;
		queryClient.removeQueries({
			queryKey: billingQueryKeys.status(workspaceID),
			exact: true
		});
	});

	async function refreshStatus(includePortalDependencies = false) {
		if (!workspaceID) return;
		authorizationDenied = false;
		const returnScope = includePortalDependencies ? billingPortalReturnScope : null;
		if (returnScope) {
			billingPortalReturnScope = null;
			await invalidateBillingDependencies(queryClient, returnScope);
		} else {
			await queryClient.invalidateQueries({
				queryKey: billingQueryKeys.status(workspaceID),
				exact: true,
				refetchType: 'none'
			});
		}
		await billingStatusQuery.refetch();
	}

	function refreshAfterReturn() {
		if (document.visibilityState === 'visible') void refreshStatus(true);
	}

	async function openPaymentRecovery() {
		const actorID = get(auth).user?.id ?? '';
		const targetWorkspaceID = workspaceID;
		const organizationID = status?.organization_id ?? '';
		const route = `${window.location.pathname}${window.location.search}`;
		if (!actorID || !targetWorkspaceID || !status?.can_manage_billing || recoveryBusy) return;
		const requestSequence = ++recoveryRequestSequence;
		const isCurrentRequest = () =>
			active &&
			requestSequence === recoveryRequestSequence &&
			targetWorkspaceID === workspaceID &&
			get(auth).user?.id === actorID &&
			`${window.location.pathname}${window.location.search}` === route;
		recoveryBusy = true;
		recoveryError = '';
		try {
			const { data, error } = await client.POST('/billing/portal', {
				body: billingPortalBody(targetWorkspaceID, 'update_payment_method')
			});
			if (!isCurrentRequest()) return;
			if (error || !data?.url) throw new Error(error?.detail || m.billing_recovery_open_failed());
			billingPortalReturnScope = {
				workspaceID: targetWorkspaceID,
				organizationID
			};
			if (!isCurrentRequest()) return;
			window.location.assign(data.url);
		} catch (cause) {
			if (isCurrentRequest()) {
				recoveryError = cause instanceof Error ? cause.message : m.billing_recovery_open_failed();
			}
		} finally {
			if (isCurrentRequest()) recoveryBusy = false;
		}
	}

	function formatRecoveryDate(value: string | undefined) {
		if (!value) return '';
		const parsed = new Date(value);
		if (Number.isNaN(parsed.getTime())) return '';
		return new Intl.DateTimeFormat(getLocaleTag(), {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(parsed);
	}
</script>

<svelte:window onfocus={refreshAfterReturn} onpageshow={refreshAfterReturn} />
<svelte:document onvisibilitychange={refreshAfterReturn} />

<!-- A failed status check is not the person's problem to solve here; it retries on return. -->
{#if status && requiresBillingRecovery(status)}
	<AppToast
		message={m.billing_recovery_notice_title()}
		description={[
			m.billing_recovery_notice_body(),
			recoveryDate && `${m.billing_recovery_notice_since({ date: recoveryDate })}.`,
			!status.can_manage_billing && m.billing_recovery_notice_member_action()
		]
			.filter(Boolean)
			.join(' ')}
		tone="warning"
		actionLabel={status.can_manage_billing ? m.common_update_payment_method() : undefined}
		onAction={() => void openPaymentRecovery()}
	/>
{/if}
{#if recoveryError}
	<AppToast
		message={recoveryError}
		tone="error"
		onDismiss={() => (recoveryError = '')}
		actionLabel={m.common_retry()}
		onAction={() => void openPaymentRecovery()}
	/>
{/if}
