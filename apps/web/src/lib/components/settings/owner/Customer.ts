import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { formatDateTime } from '#lib/relative-time.ts';

type Customer = components['schemas']['OwnerCustomer'];
type Organization = components['schemas']['OwnerOrganization'];

export type Review = { person: Customer } & (
	| { action: 'revoke_sessions' | 'mark_test' | 'mark_real'; org?: never }
	| { action: 'grant' | 'clear_grant'; org: Organization }
);

export function planName(plan: string) {
	switch (plan) {
		case 'founder':
			return m.settings_plan_founder();
		case 'team':
			return m.settings_plan_team();
		case 'agency':
			return m.settings_plan_agency();
		default:
			return plan;
	}
}

function statusLabel(status: string) {
	switch (status) {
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
		case 'none':
			return m.settings_billing_status_none();
		default:
			return status;
	}
}

export function subscriptionLabel(org: Organization) {
	return [
		planName(org.plan),
		org.provider === 'admin'
			? m.settings_configuration_source_admin()
			: org.provider === 'paddle'
				? 'Paddle'
				: org.provider,
		statusLabel(org.status),
		org.canceling && m.owner_ending(),
		org.period_end && m.settings_billing_period_ends({ date: formatDateTime(org.period_end) })
	]
		.filter(Boolean)
		.join(' · ');
}

// Refresh the reviewed state before writing. Activity counts may change while
// entering a reason and have no bearing on the grant or the selected person.
export function currentReview(
	review: Review,
	latest: components['schemas']['OwnerCustomerOutputBody']
) {
	const { person, org } = review;
	const next = latest.person;
	if (
		next.id !== person.id ||
		next.email !== person.email ||
		next.admin !== person.admin ||
		next.test !== person.test
	)
		return false;
	if (!org) return true;
	const changed = latest.organizations?.find((other) => other.id === org.id);
	return (
		changed &&
		changed.user_id === person.id &&
		changed.role === 'owner' &&
		changed.name === org.name &&
		changed.plan === org.plan &&
		changed.provider === org.provider &&
		changed.status === org.status &&
		changed.period_end === org.period_end &&
		changed.canceling === org.canceling &&
		changed.grant_plan === org.grant_plan &&
		changed.grant_until === org.grant_until
	);
}
