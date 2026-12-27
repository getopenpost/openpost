<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { untrack } from 'svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import CouponPreview from './CouponPreview.svelte';
	import {
		duration,
		money,
		periodLabel,
		validateOffer,
		type Coupon,
		type Offer,
		type Price
	} from './coupon.ts';

	let {
		initial,
		prices,
		coupons,
		onReview,
		onCancel
	}: {
		initial: Offer;
		prices: Price[];
		coupons: Coupon[];
		onReview: (offer: Offer) => void;
		onCancel: () => void;
	} = $props();
	const start = untrack(() => initial);
	let priceID = $state(start.price.id);
	let code = $state(start.code);
	let amount = $state(String(start.amount / 100));
	let kind = $state(start.kind);
	let periods = $state(start.periods);
	let limit = $state(start.limit);
	let expiry = $state(start.expires_at.slice(0, 10));
	let attempted = $state(false);
	const offer = $derived<Offer>({
		code,
		price: prices.find((p) => p.id === priceID) ?? start.price,
		kind,
		periods,
		limit,
		amount: /^\d+(?:[.,]\d{1,2})?$/.test(amount)
			? Math.round(Number(amount.replace(',', '.')) * 100)
			: 0,
		expires_at: expiry + 'T23:59:59Z'
	});
	const problem = $derived(validateOffer(offer, coupons));
	function review(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		if (!problem) onReview({ ...offer, code: offer.code.toUpperCase() });
	}
</script>

<form class="@container min-w-0 space-y-4 text-sm" onsubmit={review}>
	<div class="grid min-w-0 items-start gap-5 @2xl:grid-cols-2">
		<div class="grid min-w-0 gap-3">
			<label class="grid min-w-0 gap-1"
				>{m.owner_billing_code()}<Input
					dir="ltr"
					bind:value={code}
					autocomplete="off"
					maxlength={32}
				/></label
			>
			<div class="grid min-w-0 gap-3 @md:grid-cols-2">
				<label class="grid min-w-0 gap-1"
					>{m.owner_billing_type()}<AppSelect
						ariaLabel={m.owner_billing_type()}
						bind:value={kind}
						options={[
							{ value: 'percentage', label: m.owner_billing_percent() },
							{ value: 'flat', label: m.owner_billing_fixed() }
						]}
					/></label
				>
				<label class="grid min-w-0 gap-1"
					>{m.owner_billing_amount()}<Input inputmode="decimal" bind:value={amount} /></label
				>
			</div>
			<label class="grid min-w-0 gap-1"
				>{m.owner_billing_price()}<AppSelect
					ariaLabel={m.owner_billing_price()}
					bind:value={priceID}
					options={prices.map((price) => ({
						value: price.id,
						label: [price.plan, periodLabel(price.period), money(price.cents)].join(' · ')
					}))}
				/></label
			>
			<label class="grid min-w-0 gap-1"
				>{m.owner_billing_duration()}<AppSelect
					ariaLabel={m.owner_billing_duration()}
					bind:value={() => String(periods), (next) => (periods = Number(next))}
					options={[1, 3, 6, 0].map((count) => ({
						value: String(count),
						label: duration(offer.price.period, count)
					}))}
				/></label
			>
			<div class="grid min-w-0 gap-3 @md:grid-cols-2">
				<label class="grid min-w-0 gap-1"
					>{m.owner_billing_limit()}<Input
						type="number"
						bind:value={limit}
						min="1"
						step="1"
					/></label
				>
				<label class="grid min-w-0 gap-1"
					>{m.owner_billing_redeem()}<Input type="date" bind:value={expiry} /></label
				>
			</div>
		</div>
		<CouponPreview {offer} />
	</div>
	{#if attempted && problem}<InlineNotice tone="error" message={problem} />{/if}
	<div class="flex flex-wrap gap-2">
		<Button type="submit" multiline>{m.owner_billing_review()}</Button>
		<Button variant="ghost" type="button" onclick={onCancel}>{m.common_cancel()}</Button>
	</div>
</form>
