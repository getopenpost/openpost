<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ownerCouponsOptions } from '#lib/query/owner-billing.ts';
	import CouponForm from './CouponForm.svelte';
	import CouponPreview from './CouponPreview.svelte';
	import {
		billingError,
		confirmation,
		couponDraft,
		couponStatus,
		environmentLabel,
		newOffer,
		periodLabel,
		type Coupon,
		type Offer
	} from './coupon.ts';

	let { onDraft, create = false }: { onDraft: (text: string) => void; create?: boolean } = $props();
	const list = createQuery(ownerCouponsOptions);
	const prices = $derived(list.data?.prices ?? []);
	const coupons = $derived(list.data?.coupons ?? []);
	let editing = $state(untrack(() => create));
	let initial = $state<Offer>();
	let review = $state<{ coupon: Coupon; archive: boolean; environment: string }>();
	let reason = $state('');
	let busy = $state(false);
	let error = $state('');
	let outcome = $state('');
	let expanded = $state('');
	function start(offer?: Offer) {
		initial = newOffer(offer?.price ?? prices[0], offer);
		editing = true;
		error = '';
		outcome = '';
		expanded = '';
	}
	function check(coupon: Coupon, archive: boolean) {
		review = { coupon, archive, environment: list.data?.environment ?? '' };
		initial = coupon.offer;
		error = '';
		reason = '';
		outcome = '';
	}
	function back() {
		if (!review || review.archive) editing = false;
		review = undefined;
		error = '';
	}
	async function refresh() {
		outcome = '';
		error = '';
		expanded = '';
		await list.refetch();
	}
	async function save() {
		if (!review || !reason.trim() || busy) return;
		busy = true;
		error = '';
		const { coupon, archive, environment } = review;
		try {
			const { data, response } = await client.POST('/admin/owner/coupons', {
				body: {
					confirmation: confirmation(environment, reason),
					action: archive ? 'archive_coupon' : 'create_coupon',
					coupon
				}
			});
			if (!data) {
				error = billingError(response.status);
				if (response.status < 500 && response.status !== 409) return;
			} else if (data.status === 'confirmed') outcome = m.owner_billing_confirmed();
			else error = m.owner_billing_pending();
		} catch {
			error = m.owner_billing_pending();
		} finally {
			busy = false;
		}
		review = undefined;
		editing = false;
		initial = undefined;
		reason = '';
		const fresh = await list.refetch();
		if (!archive && outcome)
			expanded = fresh.data?.coupons?.find((c) => c.offer.code === coupon.offer.code)?.id ?? '';
	}
</script>

<div class="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
	{#if list.isError}
		<InlineNotice tone="error" message={m.owner_billing_unavailable()}>
			{#snippet actions()}<Button variant="outline" onclick={refresh}>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{:else if list.isPending}
		<PageLoading layout="sections" label={m.common_loading()} />
	{:else if list.data}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="font-medium">{environmentLabel(review?.environment ?? list.data.environment)}</p>
			{#if !editing && !review}
				<div class="flex flex-wrap gap-2">
					<Button variant="ghost" disabled={list.isFetching} onclick={refresh}
						>{m.common_refresh()}</Button
					>
					{#if prices.length}<Button multiline disabled={list.isFetching} onclick={() => start()}
							>{m.owner_billing_new()}</Button
						>{/if}
				</div>
			{/if}
		</div>
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{#if outcome}<p role="status">{outcome}</p>{/if}
		{#if list.data.pending?.length}
			<InlineNotice
				tone="warning"
				message={m.owner_billing_pending() + ' ' + list.data.pending.join(', ')}
			/>
		{/if}
		{#if review}
			<div class="max-w-lg space-y-3">
				<CouponPreview offer={review.coupon.offer} used={review.coupon.used} />
				<p class="text-muted-foreground">
					{review.archive ? m.owner_billing_archive_hint() : m.owner_billing_limit_note()}
				</p>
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
						variant={review.archive ? 'destructive' : 'primary'}
						disabled={!reason.trim() || busy}
						onclick={save}
						>{review.archive ? m.owner_billing_archive() : m.owner_billing_create()}</Button
					>
					<Button variant="ghost" disabled={busy} onclick={back}>{m.common_back()}</Button>
				</div>
			</div>
		{:else if editing && prices.length}
			<CouponForm
				initial={initial ?? newOffer(prices[0])}
				{prices}
				{coupons}
				onReview={(offer) => check({ id: '', offer, used: 0, status: '', updated_at: '' }, false)}
				onCancel={back}
			/>
		{:else}
			<div class="divide-y">
				{#each coupons as coupon (coupon.id)}
					{@const offer = coupon.offer}
					<div class="min-w-0 space-y-3 py-3">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="min-w-0">
								<p class="font-medium"><bdi>{offer.code}</bdi> · {couponStatus(coupon.status)}</p>
								<p class="text-muted-foreground">
									{offer.price.plan} · {periodLabel(offer.price.period)} · {offer.limit
										? m.owner_billing_used({ used: coupon.used, limit: offer.limit })
										: m.owner_billing_unlimited({ used: coupon.used })}
								</p>
							</div>
							<Button
								variant="outline"
								multiline
								aria-expanded={expanded === coupon.id}
								onclick={() => (expanded = expanded === coupon.id ? '' : coupon.id)}
								>{expanded === coupon.id ? m.common_close() : m.owner_billing_review()}</Button
							>
						</div>
						{#if expanded === coupon.id}
							<div class="max-w-lg"><CouponPreview {offer} used={coupon.used} /></div>
							<div class="flex flex-wrap gap-2">
								{#if coupon.status === 'active' && !list.data.pending?.includes(offer.code)}<Button
										multiline
										variant="outline"
										onclick={() => onDraft(couponDraft(offer))}>{m.owner_billing_draft()}</Button
									>{/if}
								<Button multiline variant="outline" onclick={() => start(offer)}
									>{m.common_duplicate()}</Button
								>
								{#if coupon.status !== 'archived' && !list.data.pending?.includes(offer.code)}<Button
										multiline
										variant="ghost"
										onclick={() => check(coupon, true)}>{m.owner_billing_archive()}</Button
									>{/if}
							</div>
						{/if}
					</div>
				{:else}
					<p class="text-muted-foreground">{m.owner_billing_empty()}</p>
				{/each}
			</div>
		{/if}
	{/if}
</div>
