import type { BillingPeriod } from '#lib/billing.ts';
import { formatMoney } from '#lib/format-number.ts';
import { m } from '#lib/paraglide/messages.js';
import type { CheckoutEventsData } from '@paddle/paddle-js';

/** What Paddle says this purchase costs, tax included, once it knows where the buyer is. */
export interface CheckoutQuote {
	currency: string;
	dueToday: number;
	/** The amount of every later payment. */
	recurring: number;
	recurringTax: number;
}

/** Null until Paddle has priced the plan the page asked for, so an older price never shows. */
export function checkoutQuote(
	data: CheckoutEventsData | undefined,
	priceID: string
): CheckoutQuote | null {
	const recurring = data?.recurring_totals;
	if (!data || !recurring || !data.items.some((item) => item.price_id === priceID)) return null;
	return {
		currency: data.currency_code,
		dueToday: data.totals.total,
		recurring: recurring.total,
		recurringTax: recurring.tax
	};
}

/** Every later payment in one breath, such as "$29/month". */
export function recurringPrice(quote: CheckoutQuote, period: BillingPeriod): string {
	return (
		formatMoney(quote.recurring, quote.currency) +
		(period === 'annual' ? m.purchase_choice_per_year() : m.settings_price_per_month())
	);
}
