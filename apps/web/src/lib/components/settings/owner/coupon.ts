import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

export type Coupon = components['schemas']['OwnerCoupon'];
export type Offer = components['schemas']['OwnerOffer'];
export type Price = components['schemas']['OwnerPrice'];
export type Subscription = components['schemas']['OwnerSubscription'];

export function confirmation(
	environment: string,
	reason: string
): components['schemas']['OwnerConfirmation'] {
	if (environment !== 'production' && environment !== 'sandbox')
		throw new Error(m.owner_billing_stale());
	return {
		environment,
		reason: reason.trim(),
		operation_id: crypto.randomUUID()
	};
}

export function billingError(status: number) {
	switch (status) {
		case 403:
			return m.owner_billing_signin();
		case 400:
		case 409:
			return m.owner_billing_stale();
		case 422:
			return m.owner_billing_failed();
		default:
			return m.owner_billing_pending();
	}
}

export function environmentLabel(environment: string) {
	return m.owner_billing_environment({
		mode: environment === 'production' ? m.owner_billing_production() : m.owner_billing_sandbox()
	});
}

export function money(amount: number, currency = 'USD') {
	const fmt = new Intl.NumberFormat(getLocaleTag(), {
		style: 'currency',
		currency
	});
	return fmt.format(amount / 10 ** (fmt.resolvedOptions().maximumFractionDigits ?? 2));
}

export function periodLabel(period: string) {
	return period === 'annual' ? m.owner_billing_annual() : m.checkout_monthly();
}

export function duration(period: string, count: number) {
	const annual = period === 'annual';
	if (!count) return annual ? m.owner_billing_every_year() : m.owner_billing_every_month();
	if (count === 1) return annual ? m.owner_billing_first_year() : m.owner_billing_first_month();
	return annual ? m.owner_billing_years({ count }) : m.owner_billing_months({ count });
}

export function dateUTC(date: string) {
	return new Intl.DateTimeFormat(getLocaleTag(), {
		timeZone: 'UTC',
		dateStyle: 'medium',
		timeStyle: 'long'
	}).format(new Date(date));
}

export function couponDraft(offer: Offer) {
	const params = {
		code: offer.code,
		discount:
			offer.kind === 'flat'
				? money(offer.amount)
				: new Intl.NumberFormat(getLocaleTag(), {
						style: 'percent',
						maximumFractionDigits: 2
					}).format(offer.amount / 10000),
		plan: offer.price.plan,
		period: periodLabel(offer.price.period),
		duration: duration(offer.price.period, offer.periods)
	};
	return offer.expires_at
		? m.owner_billing_draft_text({
				...params,
				expiry: dateUTC(offer.expires_at)
			})
		: m.owner_billing_draft_forever(params);
}

export function couponStatus(status: string) {
	switch (status) {
		case 'active':
			return m.settings_billing_status_active();
		case 'archived':
			return m.owner_billing_archived();
		case 'expired':
			return m.owner_billing_expired();
		case 'exhausted':
			return m.owner_billing_exhausted();
		default:
			return status;
	}
}

export function newOffer(price: Price, source?: Offer): Offer {
	const { code = '', kind = 'percentage', amount = 2000, periods = 3, limit = 10 } = source ?? {};
	return {
		price,
		kind,
		amount,
		code: code ? code.slice(0, 29) + 'NEW' : '',
		periods: [0, 1, 3, 6].includes(periods) ? periods : 1,
		limit: limit || 10,
		expires_at: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) + 'T23:59:59Z'
	};
}

export function discounted(offer: Offer) {
	const { price, kind, amount } = offer;
	if (
		!Number.isSafeInteger(amount) ||
		amount <= 0 ||
		amount > (kind === 'flat' ? price.cents : 10000)
	)
		return;
	return price.cents - (kind === 'flat' ? amount : Math.round((price.cents * amount) / 10000));
}

export function validateOffer(offer: Offer, coupons: Coupon[]) {
	if (!/^[a-zA-Z0-9]{1,32}$/.test(offer.code)) return m.owner_billing_code_error();
	if (coupons.some((c) => c.offer.code.toUpperCase() === offer.code.toUpperCase()))
		return m.owner_billing_duplicate_error();
	if (discounted(offer) === undefined) return m.owner_billing_amount_error();
	if (!Number.isSafeInteger(offer.limit) || offer.limit < 1) return m.owner_billing_limit_error();
	if (!(Date.parse(offer.expires_at) > Date.now())) return m.owner_billing_date_error();
	return '';
}
