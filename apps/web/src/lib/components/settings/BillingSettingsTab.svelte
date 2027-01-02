<script lang="ts">
	import { externalHref, navigateTo } from '#lib/leave-app.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { get } from 'svelte/store';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatBytes as formatByteSize } from '#lib/byte-size.ts';
	import {
		billingPeriodFromSearchParams,
		checkoutPathForPlan,
		hostedPlanFromSearchParams,
		type BillingPeriod,
		type HostedPlanID
	} from '#lib/billing.ts';
	import {
		billingPortalBody,
		requiresBillingRecovery,
		type BillingPortalPurpose
	} from '#lib/billing-recovery.ts';
	import {
		billingPlans as billingPlanDefinitions,
		type BillingStatus,
		type ProviderCostSummary
	} from '#lib/settings/settings-data.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import PlanChangeDialog from '#lib/components/settings/plan-change-dialog.svelte';
	import { segments } from '@openpost/ui/motion';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		billingQueryKeys,
		billingStatusQueryOptions,
		OpenPostQueryError
	} from '@openpost/query-catalog';
	import { billingQueryAPI, invalidateBillingDependencies } from '#lib/query/billing.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { formatRecordDate, formatRecordTime } from '#lib/relative-time.ts';
	import { formatCount, NO_VALUE } from '#lib/format-number.ts';

	let billingBusyPlan = $state('');
	let billingPortalBusy = $state(false);
	let billingError = $state('');
	let handledCheckoutPlan = '';
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const billingQuery = createQuery(
		() => billingStatusQueryOptions(billingQueryAPI, workspaceID),
		() => queryClient
	);
	const billingAuthorizationFailed = $derived(
		billingQuery.error instanceof OpenPostQueryError &&
			(billingQuery.error.status === 401 || billingQuery.error.status === 403)
	);
	const billingStatus = $derived(
		!billingAuthorizationFailed && billingQuery.data
			? presentBillingStatus(billingQuery.data)
			: null
	);
	const billingStatusLoading = $derived(Boolean(workspaceID) && billingQuery.isPending);
	const billingLoadError = $derived(
		billingQuery.error ? toUserMessage(billingQuery.error, m.settings_billing_load_failed()) : ''
	);
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.billing);
	$effect(() => reportInitialLoad(billingStatusLoading));
	let billingPortalRequestSequence = 0;
	let active = true;
	let billingPortalReturnScope = $state<{
		workspaceID: string;
		organizationID: string;
	} | null>(null);

	onDestroy(() => {
		active = false;
		billingPortalRequestSequence += 1;
	});

	function isCurrentBillingTarget(workspaceID: string, organizationID: string) {
		return (
			workspaceCtx.currentWorkspace?.id === workspaceID &&
			(workspaceCtx.currentWorkspace?.organization_id ?? '') === organizationID
		);
	}

	function billingPlanName(planID: string) {
		if (planID === 'founder') return m.settings_plan_founder();
		if (planID === 'team') return m.settings_plan_team();
		if (planID === 'agency') return m.settings_plan_agency();
		return planID;
	}

	function billingPlanDescription(planID: string) {
		if (planID === 'founder') return m.settings_plan_founder_description();
		if (planID === 'team') return m.settings_plan_team_description();
		if (planID === 'agency') return m.settings_plan_agency_description();
		return '';
	}

	function billingPlanLimitLabel(limit: { readonly kind: string; readonly count: number }) {
		const value = formatCount(limit.count);
		if (limit.kind === 'workspaces') {
			return limit.count === 1
				? m.settings_plan_limit_workspace_one()
				: m.settings_plan_limit_workspaces({ value });
		}
		if (limit.kind === 'social_accounts') {
			return limit.count === 1
				? m.settings_plan_limit_social_account_one()
				: m.settings_plan_limit_social_accounts({ value });
		}
		if (limit.kind === 'scheduled_posts_monthly') {
			return m.settings_plan_limit_scheduled_posts({ value });
		}
		if (limit.kind === 'media_gb') return m.settings_plan_limit_media({ value });
		if (limit.kind === 'included_seats') return m.settings_plan_limit_seats({ value });
		return value;
	}

	function billingMetricLabel(metric: string) {
		if (metric === 'scheduled_posts_monthly') return m.settings_usage_scheduled_posts();
		if (metric === 'published_posts_monthly') return m.settings_usage_published_posts();
		if (metric === 'media_bytes_uploaded_monthly') return m.settings_usage_uploaded_media();
		if (metric === 'provider_write_calls_monthly') return m.settings_usage_provider_calls();
		return metric;
	}

	function billingStatusLabel(status: string) {
		const normalized = status.toLowerCase();
		if (normalized === 'none') return m.settings_billing_status_none();
		if (normalized === 'active') return m.settings_billing_status_active();
		if (normalized === 'trialing') return m.settings_billing_status_trialing();
		if (normalized === 'past_due') return m.settings_billing_status_past_due();
		if (normalized === 'canceled' || normalized === 'cancelled') {
			return m.settings_billing_status_canceled();
		}
		return status;
	}

	function providerCostName(provider: string) {
		return provider === 'x_activity'
			? m.settings_provider_costs_messages()
			: m.settings_provider_costs();
	}

	function providerCostOperationLabel(operation: string) {
		if (operation === 'post_read') return m.analytics_content_title();
		if (operation === 'user_read') return m.common_connected_accounts();
		if (operation === 'post_create') return m.settings_provider_cost_post_create();
		if (operation === 'post_create_with_url') {
			return m.settings_provider_cost_post_create_with_url();
		}
		if (operation === 'dm_received') return m.settings_provider_cost_dm_received();
		return operation;
	}

	function providerCostRequestLabel(count: number) {
		const formatted = formatCount(count);
		return count === 1
			? m.settings_provider_cost_request_one()
			: m.settings_provider_cost_requests({ count: formatted });
	}

	function providerCostReservationLabel(count: number) {
		const formatted = formatCount(count);
		return count === 1
			? m.settings_provider_cost_reservation_one()
			: m.settings_provider_cost_reservations({ count: formatted });
	}

	function formatProviderCost(microunits: number, currency: string) {
		const amount = microunits / 1_000_000;
		try {
			return new Intl.NumberFormat(getLocaleTag(), {
				style: 'currency',
				currency,
				minimumFractionDigits: 2,
				maximumFractionDigits: 3
			}).format(amount);
		} catch {
			return `${amount.toFixed(3)} ${currency}`;
		}
	}

	const allowance = $derived(billingStatus?.ai_allowance);
	function aiFeature(feature: string) {
		switch (feature) {
			case 'pictures':
				return m.ai_allowance_pictures();
			case 'clips':
				return m.ai_allowance_clips();
			case 'assistant':
				return m.ai_allowance_editor();
			case 'workflows':
				return m.workflows_title();
			case 'inbox':
				return m.common_inbox();
			default:
				return m.ai_allowance_writing();
		}
	}
	function aiAmount(micros: number) {
		if (micros > 0 && micros < 1000)
			return m.ai_allowance_small({ amount: formatProviderCost(1000, 'USD') });
		return formatProviderCost(micros, 'USD');
	}

	function providerCostExposure(cost: ProviderCostSummary) {
		return cost.cost_microusd + cost.reserved_cost_microusd;
	}

	function presentBillingStatus(
		status: components['schemas']['BillingStatusResponse']
	): BillingStatus {
		return {
			...status,
			status: status.status ?? 'none',
			provider_costs: status.provider_costs ?? null
		};
	}

	function providerCostBudgetLabel(cost: ProviderCostSummary) {
		return m.settings_provider_cost_budget({
			confirmed: formatProviderCost(cost.cost_microusd, cost.currency),
			reserved: formatProviderCost(cost.reserved_cost_microusd, cost.currency),
			budget: formatProviderCost(cost.budget_microusd, cost.currency)
		});
	}

	function providerCostProgress(cost: ProviderCostSummary) {
		const exposure = providerCostExposure(cost);
		if (cost.budget_microusd <= 0) return exposure > 0 ? 100 : 0;
		return Math.min(100, Math.round((exposure / cost.budget_microusd) * 100));
	}

	async function loadBillingStatus() {
		if (workspaceID) await billingQuery.refetch();
	}

	async function startCheckout(planID: HostedPlanID, period: BillingPeriod) {
		if (billingStatus && !billingStatus.can_manage_billing) return;
		billingBusyPlan = planID;
		await goto(resolveAppPath(checkoutPathForPlan(planID, period)));
		billingBusyPlan = '';
	}

	function choosePlan(planID: HostedPlanID, period: BillingPeriod) {
		if (!hasActiveBillingPlan) return startCheckout(planID, period);
		if (!canChangePlan || isCurrentPlan(planID, period)) return;
		planChange = { planID, period, title: planChangeLabel(planID, period) };
		planChangeOpen = true;
	}

	function isCurrentPlan(planID: string, period: BillingPeriod) {
		if (!hasActiveBillingPlan || billingStatus?.plan_id !== planID) return false;
		return !currentPeriod || currentPeriod === period;
	}

	/** Names the result, so the button that opens the dialog and the one that confirms agree. */
	function planChangeLabel(planID: HostedPlanID, period: BillingPeriod) {
		const yearly = period === 'annual';
		if (planID === billingStatus?.plan_id) {
			return yearly ? m.settings_plan_switch_yearly() : m.settings_plan_switch_monthly();
		}
		const plan = billingPlanName(planID);
		if (period === currentPeriod) return m.settings_plan_switch({ plan });
		return yearly
			? m.settings_plan_switch_plan_yearly({ plan })
			: m.settings_plan_switch_plan_monthly({ plan });
	}

	async function openBillingPortal(purpose: BillingPortalPurpose = 'manage') {
		const actorID = get(auth).user?.id ?? '';
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		const organizationID =
			billingStatus?.organization_id ?? workspaceCtx.currentWorkspace?.organization_id ?? '';
		if (!actorID || !workspaceID || !billingStatus?.can_manage_billing || !billingStatus?.plan_id)
			return;
		const requestSequence = ++billingPortalRequestSequence;
		const isCurrentRequest = () =>
			active &&
			requestSequence === billingPortalRequestSequence &&
			get(auth).user?.id === actorID &&
			isCurrentBillingTarget(workspaceID, organizationID);
		billingPortalBusy = true;
		billingError = '';
		try {
			const { data, error: err } = organizationID
				? await client.POST('/organizations/{id}/billing/portal', {
						params: { path: { id: organizationID }, query: { purpose } }
					})
				: await client.POST('/billing/portal', {
						body: billingPortalBody(workspaceID, purpose)
					});
			if (!isCurrentRequest()) return;
			if (err || !data?.url) throw new Error(m.settings_action_failed(), { cause: err });
			billingPortalReturnScope = { workspaceID, organizationID };
			if (!isCurrentRequest()) return;
			navigateTo(data.url);
		} catch (e) {
			if (isCurrentRequest()) {
				billingError = toUserMessage(e, m.settings_action_failed());
			}
		} finally {
			if (isCurrentRequest()) billingPortalBusy = false;
		}
	}

	async function refreshBillingAfterReturn() {
		if (
			document.visibilityState === 'visible' &&
			workspaceCtx.currentWorkspace?.id &&
			!billingStatusLoading
		) {
			const returnScope = billingPortalReturnScope;
			billingPortalReturnScope = null;
			if (returnScope) await invalidateBillingDependencies(queryClient, returnScope);
			else {
				await queryClient.invalidateQueries({
					queryKey: billingQueryKeys.status(workspaceCtx.currentWorkspace.id),
					exact: true,
					refetchType: 'none'
				});
			}
			await loadBillingStatus();
		}
	}

	function formatBillingValue(metric: string, value: number): string {
		if (metric.includes('bytes')) {
			return formatBytes(value);
		}
		return formatCount(value);
	}

	function formatPlanPrice(amount: number): string {
		return new Intl.NumberFormat(getLocaleTag(), {
			style: 'currency',
			currency: 'USD',
			maximumFractionDigits: 0
		}).format(amount);
	}

	function formatBytes(value: number): string {
		// Billing surfaces quote decimal (SI) sizes, matching plan catalog limits.
		return formatByteSize(value, { locale: getLocaleTag(), base: 'si' }) ?? NO_VALUE;
	}

	function planPrice(
		plan: { monthlyPriceUSD: number; annualPriceUSD: number },
		period: BillingPeriod
	) {
		return period === 'annual'
			? m.settings_plan_price_yearly({ amount: formatPlanPrice(plan.annualPriceUSD) })
			: m.settings_plan_price_monthly({ amount: formatPlanPrice(plan.monthlyPriceUSD) });
	}

	const billingPlans = $derived(
		billingPlanDefinitions.map((plan) => ({
			...plan,
			name: billingPlanName(plan.id),
			workspaceLabel: billingPlanLimitLabel({ kind: 'workspaces', count: plan.workspaces }),
			description: billingPlanDescription(plan.id),
			limits: plan.limits.map(billingPlanLimitLabel)
		}))
	);
	const currentBillingPlan = $derived(
		billingPlans.find((plan) => plan.id === billingStatus?.plan_id) ?? null
	);
	// A limit of nothing that nothing was spent from says nothing.
	const providerCosts = $derived(
		(billingStatus?.provider_costs ?? []).filter(
			(cost) => cost.budget_microusd > 0 || providerCostExposure(cost) > 0
		)
	);
	const hasActiveBillingPlan = $derived(
		Boolean(
			billingStatus?.plan_id &&
			['active', 'trialing'].includes((billingStatus.status ?? '').toLowerCase())
		)
	);
	const currentPeriod = $derived(billingStatus?.billing_period);
	const currentPrice = $derived(
		currentBillingPlan && currentPeriod ? planPrice(currentBillingPlan, currentPeriod) : ''
	);
	const billingRecoveryRequired = $derived(requiresBillingRecovery(billingStatus));
	const canChangePlan = $derived(
		hasActiveBillingPlan &&
			billingStatus?.provider === 'paddle' &&
			billingStatus.can_manage_billing &&
			!billingStatus.cancel_at_period_end
	);
	const canChoosePlan = $derived(
		hasActiveBillingPlan
			? canChangePlan
			: !billingRecoveryRequired && (!billingStatus || billingStatus.can_manage_billing)
	);
	let pickedPeriod = $state<BillingPeriod>();
	const shownPeriod = $derived(pickedPeriod ?? currentPeriod ?? 'monthly');
	let planChange = $state<{ planID: HostedPlanID; period: BillingPeriod; title: string }>();
	let planChangeOpen = $state(false);
	const hasBillingSubscription = $derived(
		Boolean(billingStatus?.provider && billingStatus.plan_id)
	);
	const requestedBillingPlan = $derived(hostedPlanFromSearchParams(page.url.searchParams));
	const monthlyBillingUsageRows = $derived.by(() => {
		if (!billingStatus) return [];
		return Object.entries(billingStatus.limits ?? {})
			.filter(([metric]) => metric.endsWith('_monthly'))
			.map(([metric, limit]) => ({
				metric,
				label: billingMetricLabel(metric),
				current: billingStatus?.usage?.[metric] ?? 0,
				limit
			}));
	});

	$effect(() => {
		if (
			requestedBillingPlan &&
			workspaceCtx.currentWorkspace &&
			billingStatus?.can_manage_billing &&
			handledCheckoutPlan !== requestedBillingPlan &&
			!billingBusyPlan
		) {
			handledCheckoutPlan = requestedBillingPlan;
			void choosePlan(
				requestedBillingPlan,
				billingPeriodFromSearchParams(page.url.searchParams) || 'monthly'
			);
		}
	});
</script>

<svelte:window onfocus={refreshBillingAfterReturn} onpageshow={refreshBillingAfterReturn} />

<SectionHeader title={m.settings_billing()} class="mb-4">
	{#snippet actions()}
		{#if billingStatus?.can_manage_billing && hasBillingSubscription}
			<AsyncActionButton
				variant="outline"
				label={m.settings_customer_portal()}
				pendingLabel={m.settings_customer_portal()}
				icon="external-link"
				state={billingPortalBusy ? 'pending' : 'idle'}
				disabled={billingPortalBusy}
				onclick={() => void openBillingPortal()}
			/>
		{/if}
	{/snippet}
</SectionHeader>

{#if billingLoadError}
	<InlineNotice tone={billingStatus ? 'warning' : 'error'} message={billingLoadError} class="mb-4">
		{#snippet actions()}
			<Button
				variant="outline"
				size="sm"
				onclick={() => void loadBillingStatus()}
				disabled={billingStatusLoading}
			>
				{m.common_retry()}
			</Button>
		{/snippet}
	</InlineNotice>
{/if}
{#if billingStatusLoading && !billingStatus}
	<div class="mb-4">
		<PageLoading layout="grid" label={m.common_loading()} items={2} />
	</div>
{:else if billingStatus}
	{#if hasBillingSubscription}
		{#if billingRecoveryRequired}
			<InlineNotice tone="error" class="mb-4">
				<div data-testid="billing-recovery-card">
					<p class="font-semibold">{m.settings_billing_recovery_title()}</p>
					<p class="mt-1 leading-6">{m.settings_billing_recovery_body()}</p>
					{#if billingStatus.past_due_since}
						<p class="mt-1 text-xs">
							{m.billing_recovery_notice_since({
								date: formatRecordTime(billingStatus.past_due_since)
							})}
						</p>
					{/if}
					<p class="mt-1 text-sm font-medium">
						{billingStatus.can_manage_billing
							? m.settings_billing_recovery_confirmation()
							: m.billing_recovery_notice_member_action()}
					</p>
					{#if billingStatus.can_manage_billing}
						<AsyncActionButton
							variant="destructive"
							class="mt-3 w-full sm:w-auto"
							label={m.common_update_payment_method()}
							pendingLabel={m.common_update_payment_method()}
							state={billingPortalBusy ? 'pending' : 'idle'}
							disabled={billingPortalBusy}
							onclick={() => void openBillingPortal('update_payment_method')}
						/>
					{/if}
				</div>
			</InlineNotice>
		{/if}

		<div class="pb-6" data-testid="billing-plan-usage">
			<div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
				<div class="min-w-0">
					<p class="text-xs font-medium text-muted-foreground">{m.settings_current_plan()}</p>
					<div class="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
						<p class="text-2xl font-semibold">
							{currentBillingPlan?.name ?? (billingStatus.plan_id || m.settings_no_active_plan())}
						</p>
						{#if currentPrice}<p class="text-sm">{currentPrice}</p>{/if}
						<p class="text-sm text-muted-foreground">
							{billingStatusLabel(billingStatus.status ?? '')}
						</p>
					</div>
					<p class="mt-1 text-sm text-muted-foreground">
						{#if billingStatus.current_period_end && billingStatus.provider === 'paddle'}
							{@const date = formatRecordDate(billingStatus.current_period_end)}
							{#if billingStatus.cancel_at_period_end}
								{m.settings_plan_ends({ date })}
							{:else if billingStatus.status === 'trialing' && currentPrice}
								{m.settings_plan_trial_until({ date, price: currentPrice })}
							{:else if billingStatus.status === 'active'}
								{m.settings_plan_renews({ date })}
							{:else}
								{m.settings_billing_period_ends({ date })}
							{/if}
						{:else if !hasActiveBillingPlan}
							{m.settings_start_checkout()}
						{/if}
					</p>
				</div>
				{#if canChangePlan && currentBillingPlan && currentPeriod}
					{@const other = currentPeriod === 'monthly' ? 'annual' : 'monthly'}
					<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
						{#if other === 'annual'}
							<p class="text-sm text-muted-foreground">
								{m.settings_plan_save_yearly({
									amount: formatPlanPrice(
										currentBillingPlan.monthlyPriceUSD * 12 - currentBillingPlan.annualPriceUSD
									)
								})}
							</p>
						{/if}
						<Button
							variant={other === 'annual' ? 'outline' : 'ghost'}
							size="sm"
							class={other === 'annual' ? undefined : '-ms-2.5 sm:ms-0'}
							onclick={() => void choosePlan(currentBillingPlan.id, other)}
						>
							{planChangeLabel(currentBillingPlan.id, other)}
						</Button>
					</div>
				{/if}
			</div>
			<div class="mt-5 border-t pt-4">
				<p class="text-xs font-medium text-muted-foreground">{m.settings_usage_month()}</p>
				{#if monthlyBillingUsageRows.length || allowance?.limit_usd}
					<div class="mt-3 grid gap-x-8 gap-y-4 sm:grid-cols-2">
						{#if allowance?.limit_usd}
							{@const used = allowance.used_microusd ?? 0}
							{@const limit = allowance.limit_usd * 1_000_000}
							{@const breakdown = Object.entries(allowance.by_feature_microusd ?? {}).sort(
								(a, b) => b[1] - a[1]
							)}
							<div class="min-w-0 text-sm sm:col-span-2">
								<div class="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
									<span>{m.workflows_ai_group()}</span>
									<span dir="ltr" class="text-muted-foreground tabular-nums"
										>{aiAmount(used)} / {formatPlanPrice(allowance.limit_usd)}</span
									>
								</div>
								<div
									role="progressbar"
									aria-label={m.workflows_ai_group()}
									aria-valuenow={Math.min(used, limit)}
									aria-valuemax={limit}
									aria-valuetext={aiAmount(used)}
									class="h-2 overflow-hidden rounded-full bg-muted"
								>
									<div
										class="h-full rounded-full bg-primary"
										style:width={`${Math.min(100, (used * 100) / limit)}%`}
									></div>
								</div>
								{#if allowance.reset_at}
									{@const date = new Intl.DateTimeFormat(getLocaleTag(), {
										month: 'long',
										day: 'numeric',
										timeZone: 'UTC'
									}).format(new Date(allowance.reset_at))}
									<p
										dir="auto"
										class="mt-1.5 text-ui-start text-xs text-pretty text-muted-foreground"
									>
										{allowance.trial
											? m.ai_allowance_trial_end({ date })
											: m.ai_allowance_reset({ date })}
									</p>
								{/if}
								{#if breakdown.length}
									<Disclosure summary={m.ai_allowance_breakdown()}>
										<dl class="space-y-1">
											{#each breakdown as [feature, cost] (feature)}
												<div class="flex flex-wrap justify-between gap-x-2">
													<dt>{aiFeature(feature)}</dt>
													<dd class="tabular-nums">{aiAmount(cost)}</dd>
												</div>
											{/each}
										</dl>
									</Disclosure>
								{/if}
							</div>
						{/if}
						{#each monthlyBillingUsageRows as row (row.metric)}
							<div class="min-w-0">
								<div class="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
									<span>{row.label}</span>
									<span class="text-muted-foreground tabular-nums">
										{formatBillingValue(row.metric, row.current)} / {formatBillingValue(
											row.metric,
											row.limit
										)}
									</span>
								</div>
								<div class="h-2 overflow-hidden rounded-full bg-muted">
									<div
										class="h-full rounded-full bg-primary"
										style:width={`${Math.min(100, Math.round((row.current / Math.max(row.limit, 1)) * 100))}%`}
									></div>
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<p class="mt-2 text-sm text-muted-foreground">{m.settings_usage_empty()}</p>
				{/if}
			</div>
		</div>

		<div class="border-t py-6" data-testid="billing-provider-boundary">
			<div class="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
				<h3 class="font-semibold">{m.settings_paddle_manages()}</h3>
				{#if billingStatus.billing_contact_email}
					<p class="text-sm [overflow-wrap:anywhere] text-muted-foreground">
						{m.settings_billing_contact()}: {billingStatus.billing_contact_email}
					</p>
				{/if}
			</div>
			{#if billingStatus.can_manage_billing && hasBillingSubscription}
				<div class="mt-3 flex flex-wrap items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onclick={() => void openBillingPortal('update_payment_method')}
						disabled={billingPortalBusy}
					>
						{m.common_update_payment_method()}
					</Button>
					<Button
						variant="outline"
						size="sm"
						onclick={() => void openBillingPortal('invoices')}
						disabled={billingPortalBusy}
					>
						{m.settings_view_invoices_receipts()}
					</Button>
					<Button
						variant="outline"
						size="sm"
						onclick={() => void openBillingPortal('billing_details')}
						disabled={billingPortalBusy}
					>
						{m.settings_update_billing_details()}
					</Button>
					{#if billingStatus.status === 'trialing' && !billingStatus.cancel_at_period_end && billingStatus.current_period_end}
						<p class="text-sm text-muted-foreground">
							{m.checkout_cancel_before({
								date: formatRecordDate(billingStatus.current_period_end)
							})}
						</p>
					{/if}
					<Button
						variant="ghost"
						size="sm"
						class="-ms-2.5 text-destructive hover:text-destructive sm:ms-auto"
						onclick={() => void openBillingPortal('cancel_subscription')}
						disabled={billingPortalBusy}
					>
						{m.settings_cancel_subscription()}
					</Button>
				</div>
			{:else if hasBillingSubscription}
				<p class="mt-3 text-sm font-medium">{m.settings_billing_owner_action()}</p>
			{/if}
		</div>
	{:else}
		<InlineNotice tone="info" message={m.settings_start_checkout()} class="mb-4" />
	{/if}

	{#if providerCosts.length}
		<div class="space-y-6 border-t py-6" data-testid="provider-cost-usage">
			{#each providerCosts as providerCost (providerCost.provider)}
				<div class="min-w-0">
					<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
						<div class="max-w-2xl">
							<h3 class="font-semibold">{providerCostName(providerCost.provider)}</h3>
						</div>
						<div class="shrink-0 text-start sm:text-end">
							<p class="text-sm text-muted-foreground">
								{providerCostBudgetLabel(providerCost)}
							</p>
						</div>
					</div>

					<div
						class="mt-4 h-2 overflow-hidden rounded-full bg-muted"
						role="progressbar"
						aria-label={providerCostBudgetLabel(providerCost)}
						aria-valuemin="0"
						aria-valuemax={Math.max(providerCost.budget_microusd, 1)}
						aria-valuenow={Math.min(
							providerCostExposure(providerCost),
							Math.max(providerCost.budget_microusd, 1)
						)}
					>
						<div
							class={[
								'h-full rounded-full',
								providerCostProgress(providerCost) >= 100
									? 'bg-destructive'
									: providerCostProgress(providerCost) >= 80
										? 'bg-amber-500'
										: 'bg-primary'
							]}
							style:width={`${providerCostProgress(providerCost)}%`}
						></div>
					</div>

					{#if providerCost.operations?.length}
						<ul class="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
							{#each providerCost.operations as operation (operation.operation)}
								<li class="flex min-w-0 items-baseline justify-between gap-3 text-sm">
									<div class="min-w-0">
										<p class="truncate">
											{providerCostOperationLabel(operation.operation)}
										</p>
										<p class="text-xs text-muted-foreground">
											{providerCostRequestLabel(operation.event_count)}
										</p>
										{#if operation.reserved_event_count > 0}
											<p class="text-xs text-amber-700 dark:text-amber-300">
												{providerCostReservationLabel(operation.reserved_event_count)}
											</p>
										{/if}
									</div>
									<div class="shrink-0 text-end">
										<p class="font-medium">
											{formatProviderCost(operation.cost_microusd, providerCost.currency)}
										</p>
										{#if operation.reserved_cost_microusd > 0}
											<p class="text-xs text-amber-700 dark:text-amber-300">
												{m.settings_provider_cost_reserved_amount({
													amount: formatProviderCost(
														operation.reserved_cost_microusd,
														providerCost.currency
													)
												})}
											</p>
										{/if}
									</div>
								</li>
							{/each}
						</ul>
					{/if}

					<div
						class="mt-4 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between"
					>
						<p class="max-w-2xl text-xs text-muted-foreground">
							{m.settings_provider_cost_estimate_note()}
						</p>
						<Button
							href={externalHref(providerCost.pricing_source_url)}
							target="_blank"
							rel="noreferrer"
							variant="ghost"
							size="sm"
							class="self-start sm:self-auto"
						>
							{m.settings_provider_cost_view_pricing()}
							<ThemeIcon role="external-link" class="ms-1 h-3.5 w-3.5" />
						</Button>
					</div>
				</div>
			{/each}
		</div>
	{/if}
{/if}

<Disclosure
	class="border-t pt-4"
	open={!hasActiveBillingPlan}
	summary={hasActiveBillingPlan ? m.settings_compare_plan() : m.settings_choose_plan()}
>
	<div class="mt-4 grid gap-3 lg:grid-cols-3">
		<div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 lg:col-span-3">
			<p class="max-w-2xl text-sm text-muted-foreground">
				{hasActiveBillingPlan &&
				billingStatus?.can_manage_billing &&
				billingStatus.cancel_at_period_end
					? m.settings_plan_ending_hint()
					: m.settings_plan_price_estimate_note()}
			</p>
			<div
				class="segments flex rounded-lg bg-muted p-1"
				{@attach segments}
				role="group"
				aria-label={m.checkout_billing_period()}
			>
				{#each [['monthly', m.checkout_monthly()], ['annual', m.settings_plan_yearly()]] as const as [period, label] (period)}
					<Button
						variant="ghost"
						size="sm"
						class={shownPeriod === period ? 'hover:bg-transparent' : 'text-muted-foreground'}
						aria-pressed={shownPeriod === period}
						onclick={() => (pickedPeriod = period)}
					>
						{label}
					</Button>
				{/each}
			</div>
		</div>
		{#each billingPlans as plan (plan.id)}
			{@const current = isCurrentPlan(plan.id, shownPeriod)}
			<article
				class={[
					'flex flex-col rounded-lg border p-4',
					plan.featured ? 'border-primary bg-primary/5' : 'border-transparent bg-muted/40'
				]}
			>
				<div class="flex items-baseline justify-between gap-3">
					<h3 class="font-semibold">{plan.name}</h3>
					<p class="font-semibold">{planPrice(plan, shownPeriod)}</p>
				</div>
				<p class="mb-3 text-sm text-muted-foreground">{plan.description}</p>
				<p class="text-sm">{plan.workspaceLabel}</p>
				<p class="mb-3 text-sm">
					{m.ai_allowance_included({ amount: formatPlanPrice(plan.aiUSD) })}
				</p>
				<p class="mb-1 text-sm font-medium">{m.settings_plan_limits_per_workspace()}</p>
				<ul class="mb-4 space-y-1 text-sm text-muted-foreground">
					{#each plan.limits as limit (limit)}
						<li>{limit}</li>
					{/each}
				</ul>
				{#if current || canChoosePlan}
					{@const label = current
						? m.settings_current_plan()
						: hasActiveBillingPlan
							? planChangeLabel(plan.id, shownPeriod)
							: m.settings_choose_named_plan({ plan: plan.name })}
					<AsyncActionButton
						class="mt-auto w-full"
						variant={plan.featured && !hasActiveBillingPlan ? 'default' : 'outline'}
						{label}
						pendingLabel={label}
						state={billingBusyPlan === plan.id ? 'pending' : 'idle'}
						disabled={current || Boolean(billingBusyPlan)}
						onclick={() => void choosePlan(plan.id, shownPeriod)}
					/>
				{/if}
			</article>
		{/each}
	</div>
</Disclosure>

{#if billingError}
	<InlineNotice tone="error" message={billingError} class="mt-4" />
{/if}

{#if planChange && billingStatus}
	<PlanChangeDialog
		bind:open={planChangeOpen}
		{workspaceID}
		organizationID={billingStatus.organization_id}
		planID={planChange.planID}
		planName={billingPlanName(planChange.planID)}
		period={planChange.period}
		title={planChange.title}
	/>
{/if}
