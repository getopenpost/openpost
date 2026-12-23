import type { ReadonlyURLSearchParams } from '$app/state';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import {
	billingPeriodFromSearchParams,
	hostedPlanFromSearchParams,
	type BillingPeriod,
	type HostedPlanID
} from '#lib/billing.ts';

export const purchaseChoiceParam = 'purchase_choice';

export type PurchaseChoice = components['schemas']['PurchaseChoiceResponse'];
export type PurchaseSelection = Pick<PurchaseChoice, 'plan_id' | 'billing_period' | 'token'>;

/** Asks the server for the choice's price and token. A token it was given must match the plan. */
async function requestPurchaseChoice(
	planID: HostedPlanID,
	billingPeriod: BillingPeriod,
	token?: string
): Promise<PurchaseChoice | null> {
	const { data } = await client.POST('/billing/purchase-choice', {
		body: { plan_id: planID, billing_period: billingPeriod, purchase_choice_token: token }
	});
	return data ?? null;
}

/**
 * The plan someone arrived with. Checkout shows it again and lets them change it before paying,
 * so an old, broken or missing choice starts over instead of stopping the sign-up.
 */
export async function resolvePurchaseChoice(
	searchParams: ReadonlyURLSearchParams
): Promise<PurchaseChoice | null> {
	const planID = hostedPlanFromSearchParams(searchParams) || 'founder';
	const billingPeriod = billingPeriodFromSearchParams(searchParams) || 'monthly';
	const token = searchParams.get(purchaseChoiceParam)?.trim();
	const kept = token ? await requestPurchaseChoice(planID, billingPeriod, token) : null;
	return kept ?? requestPurchaseChoice(planID, billingPeriod);
}

export function applyPurchaseChoice(target: URL, choice: PurchaseSelection): URL {
	target.searchParams.set('plan', choice.plan_id);
	target.searchParams.set('billing_period', choice.billing_period);
	target.searchParams.set(purchaseChoiceParam, choice.token);
	return target;
}
