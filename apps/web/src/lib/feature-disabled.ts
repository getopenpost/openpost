import { m } from '#lib/paraglide/messages.js';
import type { components } from '#lib/api/types.js';

export type FeatureKey = 'messaging' | 'engagement' | 'analytics' | 'grow';
export type FeatureState = components['schemas']['FeatureStateResponse'];

export function isFeatureEffective(
	features: FeatureState[],
	accountId: string,
	feature: FeatureKey
): boolean {
	return features.some(
		(f) => f.social_account_id === accountId && f.feature === feature && f.effective_enabled
	);
}

export function allFeatureEffectiveDisabled(
	features: FeatureState[],
	feature: FeatureKey
): boolean {
	const subset = features.filter((f) => f.feature === feature);
	if (subset.length === 0) return false;
	return subset.every((f) => !f.effective_enabled);
}

/** The account to reconnect before this feature works again, when a missing permission is why it stopped. */
export function accountToReconnect<T extends { id: string }>(
	accounts: readonly T[],
	features: readonly FeatureState[],
	feature: FeatureKey
): T | undefined {
	const blocked = features.find(
		(f) => f.feature === feature && !f.effective_enabled && f.availability === 'missing_scope'
	);
	return blocked && accounts.find((account) => account.id === blocked.social_account_id);
}

export function collectiveDisabledReason(
	features: FeatureState[],
	feature: FeatureKey,
	{ includeGeneric = true }: { includeGeneric?: boolean } = {}
): string | null {
	const subset = features.filter((f) => f.feature === feature && !f.effective_enabled);
	if (subset.length === 0) return null;
	if (subset.some((f) => f.availability === 'missing_scope'))
		return m.account_setup_reconnect_for_permissions();
	const hasPlan = subset.find((f) => f.availability === 'plan_restricted');
	if (hasPlan) return m.feature_disabled_reason_plan_restricted();
	// Off and not-yet-decided add nothing to an empty state that already says
	// the feature is off; callers that need them pass `includeGeneric`.
	if (!includeGeneric) return null;
	const hasUndecided = subset.find((f) => !f.stored_exists);
	if (hasUndecided) return m.feature_disabled_reason_undecided();
	return m.feature_disabled_reason_off();
}

export function staleGrowReasonDetail(feature: FeatureState): string {
	if (feature.availability === 'missing_scope') {
		return m.grow_feature_reconnect_description();
	}
	if (feature.availability === 'plan_restricted') {
		return m.grow_feature_plan_restricted_description();
	}
	if (!feature.stored_exists) {
		return m.feature_disabled_reason_undecided();
	}
	return m.grow_feature_disabled_description();
}
