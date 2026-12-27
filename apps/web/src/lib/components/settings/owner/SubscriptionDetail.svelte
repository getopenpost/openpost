<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ownerSubscriptionOptions } from '#lib/query/owner-billing.ts';
	import {
		billingError,
		confirmation,
		dateUTC,
		environmentLabel,
		money,
		periodLabel,
		type Subscription
	} from './coupon.ts';

	let { organizationId, onChanged }: { organizationId: string; onChanged: () => void } = $props();
	const query = createQuery(() => ownerSubscriptionOptions(organizationId));
	let reviewing = $state<Subscription>();
	let reason = $state('');
	let days = $state(7);
	let busy = $state(false);
	let error = $state('');
	let status = $state('');
	const sub = $derived(reviewing ?? query.data);

	function stateLabel(value: string) {
		switch (value) {
			case 'active':
				return m.settings_billing_status_active();
			case 'trialing':
				return m.settings_billing_status_trialing();
			case 'past_due':
				return m.settings_billing_status_past_due();
			case 'canceled':
				return m.settings_billing_status_canceled();
			case 'paused':
				return m.owner_billing_paused();
			default:
				return value;
		}
	}
	function actionLabel(value: string) {
		switch (value) {
			case 'extend_trial':
				return m.owner_billing_extend();
			case 'cancel':
				return m.owner_billing_cancel();
			case 'undo_cancel':
				return m.owner_billing_undo();
			default:
				return '';
		}
	}
	function review(value?: Subscription) {
		reviewing = value;
		reason = '';
		days = 7;
		error = '';
		status = '';
	}
	async function refresh() {
		review();
		await query.refetch();
	}
	async function save() {
		if (!reviewing || !reason.trim() || busy || reviewing.organization_id !== organizationId)
			return;
		const action = reviewing.action;
		if (action !== 'extend_trial' && action !== 'cancel' && action !== 'undo_cancel') return;
		busy = true;
		error = '';
		try {
			const { data, response } = await client.POST(
				'/admin/owner/organizations/{organization_id}/subscription',
				{
					params: { path: { organization_id: organizationId } },
					body: {
						action,
						days: action === 'extend_trial' ? days : 0,
						subscription: reviewing,
						confirmation: confirmation(reviewing.environment, reason)
					}
				}
			);
			if (!data) {
				error = billingError(response.status);
				if (response.status < 500 && response.status !== 409) return;
			} else if (data.status === 'confirmed') status = m.owner_billing_confirmed();
			else error = m.owner_billing_pending();
		} catch {
			error = m.owner_billing_pending();
		} finally {
			busy = false;
		}
		reason = '';
		reviewing = undefined;
		await query.refetch();
		onChanged();
	}
</script>

<section class="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<h3 class="font-medium">{m.owner_billing_subscription()}</h3>
		{#if !reviewing}<Button variant="ghost" disabled={query.isFetching} onclick={refresh}
				>{m.common_refresh()}</Button
			>{/if}
	</div>
	{#if query.isError}
		<InlineNotice tone="error" message={m.owner_billing_unavailable()} />
	{:else if query.isPending}
		<PageLoading layout="sections" items={1} label={m.common_loading()} />
	{:else if sub}
		{#if !sub.id}<p class="text-muted-foreground">{m.owner_billing_none()}</p>
		{:else}
			<div>
				<p>
					<bdi>{sub.organization}</bdi> · {sub.plan} · {periodLabel(sub.period)} · {stateLabel(
						sub.status
					)}
				</p>
				<p class="text-xs text-muted-foreground">
					{environmentLabel(sub.environment)} · <bdi>{sub.id}</bdi>
				</p>
				{#if reviewing}<p class="text-xs text-muted-foreground"><bdi>{organizationId}</bdi></p>{/if}
			</div>
			{#if sub.scheduled === 'cancel' && sub.effective_at}
				<p>{m.owner_billing_ends({ date: dateUTC(sub.effective_at) })}</p>
			{:else if sub.scheduled && sub.effective_at}
				<p>
					{m.owner_billing_scheduled({ action: sub.scheduled, date: dateUTC(sub.effective_at) })}
				</p>
			{:else if sub.next_billed_at}
				<p>
					{sub.status === 'trialing'
						? m.owner_billing_first_charge({ date: dateUTC(sub.next_billed_at) })
						: m.owner_billing_next_charge({ date: dateUTC(sub.next_billed_at) })}
					{#if sub.amount && sub.currency}
						· {money(Number(sub.amount), sub.currency)}{/if}
				</p>
			{/if}
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			{#if status}<p role="status">{status}</p>{/if}
			{#if sub.pending}
				<InlineNotice tone="warning" message={m.owner_billing_pending()} />
			{:else if reviewing}
				{#if sub.action === 'extend_trial'}
					<label class="grid min-w-0 gap-1"
						>{m.owner_billing_extra()}<AppSelect
							ariaLabel={m.owner_billing_extra()}
							bind:value={() => String(days), (next) => (days = Number(next))}
							disabled={busy}
							options={[3, 7, 14].map((count) => ({
								value: String(count),
								label: m.public_profile_days_many({ count })
							}))}
						/></label
					>
					<p aria-live="polite">
						{m.owner_billing_new_charge({
							date: dateUTC(
								new Date(Date.parse(sub.next_billed_at) + days * 86400000).toISOString()
							)
						})}
					</p>
				{:else if sub.action === 'cancel'}
					<p>{m.owner_billing_cancel_hint({ date: dateUTC(sub.period_end) })}</p>
				{:else}
					<p>
						{m.owner_billing_undo_hint({
							date: dateUTC(sub.period_end)
						})}{#if sub.amount && sub.currency}
							· {money(Number(sub.amount), sub.currency)}{/if}
					</p>
				{/if}
				<label class="grid min-w-0 gap-1"
					>{m.owner_admin_reason()}<Input
						bind:value={reason}
						disabled={busy}
						maxlength={500}
					/></label
				>
				<div class="flex flex-wrap gap-2">
					<Button
						multiline
						variant={sub.action === 'cancel' ? 'destructive' : 'primary'}
						disabled={!reason.trim() || busy}
						onclick={save}>{actionLabel(sub.action)}</Button
					>
					<Button variant="ghost" disabled={busy} onclick={() => review()}>{m.common_back()}</Button
					>
				</div>
			{:else if actionLabel(sub.action)}
				<Button multiline variant="outline" disabled={query.isFetching} onclick={() => review(sub)}
					>{actionLabel(sub.action)}</Button
				>
			{:else}
				<p class="text-muted-foreground">{m.owner_billing_no_change()}</p>
			{/if}
		{/if}
	{/if}
</section>
