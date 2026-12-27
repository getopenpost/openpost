<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { discounted, duration, dateUTC, money, periodLabel, type Offer } from './coupon.ts';
	let { offer, used = 0 }: { offer: Offer; used?: number } = $props();
	const net = $derived(discounted(offer));
</script>

<div
	class="min-w-0 space-y-3 rounded-lg border bg-card p-4 text-sm [overflow-wrap:anywhere] tabular-nums"
>
	<div>
		<strong class="text-base" dir="ltr">{offer.code || m.owner_billing_code()}</strong>
		<p>{offer.price.plan} · {periodLabel(offer.price.period)}</p>
	</div>
	<dl class="space-y-1">
		<div class="flex flex-wrap justify-between gap-x-3">
			<dt>{m.owner_billing_regular()}</dt>
			<dd>{money(offer.price.cents)}</dd>
		</div>
		<div class="flex flex-wrap justify-between gap-x-3 font-medium">
			<dt>{m.owner_billing_discounted()}</dt>
			<dd>{net === undefined ? '–' : money(net)}</dd>
		</div>
	</dl>
	<div>
		<p>{duration(offer.price.period, offer.periods)}</p>
		{#if offer.periods > 0}<p>{m.owner_billing_renew({ amount: money(offer.price.cents) })}</p>{/if}
	</div>
	<div>
		<p>
			{offer.limit
				? m.owner_billing_used({ used, limit: offer.limit })
				: m.owner_billing_unlimited({ used })}
		</p>
		{#if Number.isFinite(Date.parse(offer.expires_at))}<p>
				{m.links_state_expires({ date: dateUTC(offer.expires_at) })}
			</p>{/if}
	</div>
	<p class="text-xs text-muted-foreground">{m.owner_billing_estimate()}</p>
</div>
