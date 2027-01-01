import type { ReadonlyURL, ReadonlyURLSearchParams } from '$app/state';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import {
	billingPeriodFromSearchParams,
	hostedPlanFromSearchParams,
	onboardingPathForPlan,
	type BillingPeriod,
	type HostedPlanID
} from '#lib/billing.ts';
import { safeSameOriginRedirect } from '#lib/redirects.ts';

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

function withChoice(path: string, choice: ReadonlyURLSearchParams, redirect: string): string {
	const query = new URLSearchParams();
	const planID = hostedPlanFromSearchParams(choice);
	const billingPeriod = billingPeriodFromSearchParams(choice);
	if (planID && billingPeriod) {
		query.set('plan', planID);
		query.set('billing_period', billingPeriod);
		const token = choice.get(purchaseChoiceParam)?.trim();
		if (token) query.set(purchaseChoiceParam, token);
	}
	if (redirect) query.set('redirect', redirect);
	return query.size ? `${path}?${query}` : path;
}

/** The sign-in page for someone on the sign-up page, with their plan and destination. */
export function signInPath(url: ReadonlyURL): string {
	return withChoice('/login', url.searchParams, safeSameOriginRedirect(url, ''));
}

/**
 * The sign-up page for someone on the sign-in page. Setup and checkout come after sign-up anyway,
 * so a redirect to either gives up its plan and its own destination instead of being kept whole.
 */
export function signUpPath(url: ReadonlyURL): string {
	const redirect = safeSameOriginRedirect(url, '');
	const heading = redirect ? new URL(redirect, url.origin) : null;
	if (!heading || !['/onboarding', '/checkout'].includes(heading.pathname)) {
		return withChoice('/register', url.searchParams, redirect);
	}
	const choice = hostedPlanFromSearchParams(url.searchParams)
		? url.searchParams
		: heading.searchParams;
	return withChoice('/register', choice, safeSameOriginRedirect(heading, ''));
}

/** Where signing in leads. A chosen plan goes to setup, which passes on people who have a workspace. */
export function signedInPath(url: ReadonlyURL): string {
	const redirect = safeSameOriginRedirect(url, '');
	const planned = onboardingPathForPlan(
		url.searchParams.get('plan'),
		url.searchParams.get('billing_period')
	);
	if (!planned || redirect.startsWith('/invite?')) return redirect || '/';
	return withChoice('/onboarding', url.searchParams, redirect);
}
