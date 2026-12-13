import {
	presentProviderReadiness,
	type ProviderReadinessDecision,
	type ProviderReadinessPresentation
} from '#lib/provider-readiness.ts';

type ReadinessProfile = {
	social_account_id: string;
	immediate: ProviderReadinessDecision;
	scheduled: ProviderReadinessDecision;
};

type ReadinessResponse = {
	providers?: Array<{ profiles?: ReadinessProfile[] | null }> | null;
};

/** Known publishing problems for one account. Absent when nothing needs attention. */
export type AccountPublishingReadiness = {
	immediate: ProviderReadinessPresentation;
	scheduled: ProviderReadinessPresentation;
};

// The most actionable problem wins when no output profile can publish.
const stateOrder = [
	'reconnect_required',
	'disabled',
	'needs_configuration',
	'expired_proof',
	'certification_required',
	'approval_required',
	'policy_restricted',
	'trial_only',
	'degraded'
];

/**
 * Reduces workspace readiness to the accounts with a known publishing problem.
 * An operation is fine when any output profile can use it; profiles the
 * provider does not support for that operation are its limits, not problems.
 */
export function accountPublishingReadiness(
	response: ReadinessResponse
): Map<string, AccountPublishingReadiness> {
	const byAccount = new Map<string, ReadinessProfile[]>();
	for (const provider of response.providers ?? []) {
		for (const profile of provider.profiles ?? []) {
			const rows = byAccount.get(profile.social_account_id) ?? [];
			rows.push(profile);
			byAccount.set(profile.social_account_id, rows);
		}
	}
	const result = new Map<string, AccountPublishingReadiness>();
	for (const [accountId, profiles] of byAccount) {
		const immediate = operationReadiness(
			profiles.map((profile) => presentProviderReadiness(profile.immediate, 'publish_immediate'))
		);
		const scheduled = operationReadiness(
			profiles.map((profile) => presentProviderReadiness(profile.scheduled, 'publish_scheduled'))
		);
		if (immediate.quiet && scheduled.quiet) continue;
		result.set(accountId, { immediate, scheduled });
	}
	return result;
}

function operationReadiness(
	results: ProviderReadinessPresentation[]
): ProviderReadinessPresentation {
	const healthy = results.find((result) => result.quiet);
	if (healthy) return healthy;
	const problems = results.filter((result) => result.state !== 'unsupported');
	if (!problems.length) return { ...results[0], quiet: true, action: 'none' };
	return problems.reduce((worst, result) => (rank(result) < rank(worst) ? result : worst));
}

function rank(result: ProviderReadinessPresentation): number {
	const index = stateOrder.indexOf(result.state);
	return index === -1 ? stateOrder.length : index;
}
