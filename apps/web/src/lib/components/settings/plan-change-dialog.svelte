<script lang="ts">
	import { untrack } from 'svelte';
	import type { components } from '#lib/api/types.js';
	import { client } from '#lib/api/client.ts';
	import type { BillingPeriod, HostedPlanID } from '#lib/billing.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { formatMinorUnits } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { invalidateBillingDependencies } from '#lib/query/billing.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { formatRecordDate } from '#lib/relative-time.ts';
	import { showToast } from '#lib/toast.ts';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Skeleton } from '@openpost/ui/components/skeleton';

	interface Props {
		open?: boolean;
		workspaceID: string;
		organizationID: string;
		planID: HostedPlanID;
		planName: string;
		period: BillingPeriod;
		title: string;
	}

	let {
		open = $bindable(false),
		workspaceID,
		organizationID,
		planID,
		planName,
		period,
		title
	}: Props = $props();

	let preview = $state<components['schemas']['PlanChangeResponse'] | null>(null);
	let loading = $state(false);
	let pending = $state(false);
	let error = $state('');
	// Paddle or the plan's limits said no, so asking again changes nothing.
	let refused = $state(false);
	let sequence = 0;

	const yearly = $derived(period === 'annual');
	const money = (amount: string) => formatMinorUnits(amount, preview?.currency_code ?? 'USD');
	const nextDate = $derived(formatRecordDate(preview?.next_billed_at));
	const recurring = $derived(preview ? money(preview.recurring_total) : '');

	$effect(() => {
		if (!open) return;
		void [organizationID, planID, period];
		untrack(() => void loadPreview());
		return () => (sequence += 1);
	});

	async function loadPreview(notice = '') {
		const request = ++sequence;
		preview = null;
		error = notice;
		refused = false;
		loading = true;
		try {
			const result = await client.POST('/organizations/{id}/billing/plan/preview', {
				params: { path: { id: organizationID } },
				body: { plan_id: planID, billing_period: period }
			});
			if (request !== sequence) return;
			if (!result.data) {
				if (result.response.status !== 409 || !result.error?.detail) throw apiProblem(result);
				error = result.error.detail;
				refused = true;
				return;
			}
			preview = result.data;
		} catch (cause) {
			if (request === sequence)
				error = toUserMessage(cause, m.settings_plan_change_preview_failed());
		} finally {
			if (request === sequence) loading = false;
		}
	}

	async function confirm() {
		if (!preview || pending) return;
		pending = true;
		error = '';
		try {
			const result = await client.POST('/organizations/{id}/billing/plan', {
				params: { path: { id: organizationID } },
				body: {
					plan_id: planID,
					billing_period: period,
					expected_due_now: preview.due_now,
					expected_currency: preview.currency_code
				}
			});
			if (!result.data) {
				if (result.error?.code === 'plan_change_amount_changed') {
					await loadPreview(result.error.detail);
					return;
				}
				if (result.response.status !== 409 || !result.error?.detail) throw apiProblem(result);
				error = result.error.detail;
				return;
			}
			showToast(
				yearly
					? m.settings_plan_changed_yearly({ plan: planName })
					: m.settings_plan_changed_monthly({ plan: planName }),
				'success'
			);
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.settings_plan_change_failed());
		} finally {
			pending = false;
			// A failed answer can still mean the plan changed, so read it again either way.
			void invalidateBillingDependencies(queryClient, { workspaceID, organizationID });
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		aria-busy={loading || pending}
		escapeKeydownBehavior={pending ? 'ignore' : 'close'}
		interactOutsideBehavior={pending ? 'ignore' : 'close'}
		showCloseButton={false}
		mobileLayout="sheet"
		class="sm:max-w-md"
	>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
		</Dialog.Header>
		{#if error}<InlineNotice tone={preview || loading ? 'warning' : 'error'} message={error} />{/if}
		{#if preview}
			<Dialog.Description class="space-y-2 text-sm text-foreground" data-testid="plan-change-facts">
				<span class="block font-medium">
					{preview.due_now === '0'
						? m.settings_plan_change_due_nothing()
						: m.settings_plan_change_due({ amount: money(preview.due_now) })}
				</span>
				{#if preview.trialing}
					<span class="block">
						{yearly
							? m.settings_plan_change_trial_yearly({ date: nextDate, amount: recurring })
							: m.settings_plan_change_trial_monthly({ date: nextDate, amount: recurring })}
					</span>
				{:else}
					{#if preview.credit_to_balance !== '0'}
						<span class="block">
							{m.settings_plan_change_credit({ amount: money(preview.credit_to_balance) })}
						</span>
					{:else if preview.unused_credit !== '0'}
						<span class="block">
							{m.settings_plan_change_unused({ amount: money(preview.unused_credit) })}
						</span>
					{/if}
					{#if preview.balance_used !== '0'}
						<span class="block">
							{m.settings_plan_change_balance({ amount: money(preview.balance_used) })}
						</span>
					{/if}
					<span class="block">
						{yearly
							? m.settings_plan_change_next_yearly({ amount: recurring, date: nextDate })
							: m.settings_plan_change_next_monthly({ amount: recurring, date: nextDate })}
					</span>
				{/if}
				{#if preview.recurring_tax !== '0'}
					<span class="block text-muted-foreground">{m.settings_plan_change_tax()}</span>
				{/if}
			</Dialog.Description>
		{:else if loading}
			<div class="space-y-2.5 py-1" role="status" aria-label={m.common_loading()}>
				<Skeleton class="h-4 w-2/5" />
				<Skeleton class="h-4 w-full" />
				<Skeleton class="h-4 w-3/5" />
			</div>
		{/if}
		<Dialog.Footer class="max-sm:*:data-[slot=button]:flex-auto">
			<Button variant="outline" disabled={pending} onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			{#if preview || loading}
				<AsyncActionButton
					label={title}
					pendingLabel={title}
					state={pending ? 'pending' : 'idle'}
					disabled={!preview || pending}
					onclick={() => void confirm()}
				/>
			{:else if !refused}
				<Button onclick={() => void loadPreview()}>{m.common_retry()}</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
