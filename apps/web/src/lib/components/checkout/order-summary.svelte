<script lang="ts">
	import { planCatalog, type BillingPeriod } from '#lib/billing.ts';
	import { recurringPrice, type CheckoutQuote } from '#lib/checkout-quote.ts';
	import { formatMoney } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDate } from '#lib/relative-time.ts';

	interface Props {
		quote: CheckoutQuote;
		period: BillingPeriod;
		/** The first payment. Absent until the server has the checkout. */
		trialEndsAt: string | undefined;
	}

	let { quote, period, trialEndsAt }: Props = $props();

	const firstPayment = $derived(formatDate(trialEndsAt));
</script>

<div class="@container min-w-0 wrap-anywhere" data-testid="order-summary" data-replay-words>
	<dl class="grid grid-cols-1 gap-x-4 gap-y-2 text-sm @min-[18rem]:grid-cols-[minmax(0,1fr)_auto]">
		<dt class="text-base font-semibold">{m.checkout_due_today()}</dt>
		<dd class="text-base font-semibold tabular-nums @min-[18rem]:text-end">
			{formatMoney(quote.dueToday, quote.currency)}
		</dd>
		{#if firstPayment}
			<dt class="text-muted-foreground">{m.checkout_from_date({ date: firstPayment })}</dt>
			<dd class="text-muted-foreground tabular-nums @min-[18rem]:text-end">
				<bdi>{recurringPrice(quote, period)}</bdi>
				{#if quote.recurringTax > 0}
					<span class="block text-xs">
						{m.checkout_includes_tax({
							amount: formatMoney(quote.recurringTax, quote.currency)
						})}
					</span>
				{/if}
			</dd>
		{/if}
	</dl>
	{#if firstPayment && quote.dueToday === 0}
		<p class="mt-3 text-sm text-pretty text-muted-foreground">
			<span class="font-medium text-foreground"
				>{m.purchase_choice_trial({ days: planCatalog.purchase_terms.trial_days })}</span
			>
			{m.ai_allowance_trial({
				amount: formatMoney(planCatalog.purchase_terms.trial_ai_usage_usd, 'USD')
			})}
			{m.checkout_cancel_before({ date: firstPayment })}
		</p>
	{/if}
</div>
