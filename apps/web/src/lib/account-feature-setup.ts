import type { components } from '#lib/api/types.js';
import { readSessionStorage, writeSessionStorage } from '#lib/safe-storage.ts';

export type AccountFeatureState = components['schemas']['FeatureStateResponse'];
export type AccountFeatureKey = AccountFeatureState['feature'];
export type ExternalCommentSetting = components['schemas']['ExternalCommentSettingResponse'];

export interface InitialAccountFeatureChoice {
	accountId: string;
	feature: AccountFeatureKey;
	enabled: boolean;
}

// Kept for the tab, so a refresh does not ask again after someone skipped.
function setupKey(workspaceId: string, accountId: string): string {
	return `openpost_account_setup_handled:${workspaceId}:${accountId}`;
}

export function markAccountFeatureSetupHandled(workspaceId: string, accountIds: string[]) {
	for (const id of accountIds) writeSessionStorage(setupKey(workspaceId, id), '1');
}

export function unhandledAccountFeatureSetupIDs(
	workspaceId: string,
	accountIds: string[]
): string[] {
	return accountIds.filter((id) => !readSessionStorage(setupKey(workspaceId, id)));
}

/**
 * Returns true when at least one connected account has an available optional
 * feature the user has not explicitly decided yet (either unset, like Direct
 * messages, or set only by automatic connect defaults).
 */
export function needsAccountFeatureSetup(features: AccountFeatureState[]): boolean {
	return features.some(
		(feature) =>
			feature.availability === 'available' &&
			(!feature.stored_exists || feature.source === 'connect_default')
	);
}

export function offeredFeaturesByAccount(
	features: AccountFeatureState[],
	accountIds: string[]
): { accountId: string; features: AccountFeatureState[] }[] {
	const grouped = new Map<string, AccountFeatureState[]>();
	for (const feature of features) {
		if (feature.availability === 'unsupported') continue;
		const list = grouped.get(feature.social_account_id) ?? [];
		list.push(feature);
		grouped.set(feature.social_account_id, list);
	}
	const orderedIds = accountIds.length > 0 ? accountIds : [...grouped.keys()];
	const result: { accountId: string; features: AccountFeatureState[] }[] = [];
	const seen = new Set<string>();
	for (const accountId of orderedIds) {
		if (seen.has(accountId)) continue;
		seen.add(accountId);
		const list = grouped.get(accountId);
		if (list && list.length > 0) result.push({ accountId, features: list });
	}
	return result;
}

export function initialAccountFeatureChoices(
	features: AccountFeatureState[]
): InitialAccountFeatureChoice[] {
	const choices: InitialAccountFeatureChoice[] = [];
	for (const feature of features) {
		if (feature.availability === 'unsupported') continue;
		choices.push({
			accountId: feature.social_account_id,
			feature: feature.feature,
			enabled: feature.stored_exists ? feature.stored_enabled : feature.effective_enabled
		});
	}
	return choices;
}

export function initialExternalCommentChoices(
	settings: readonly ExternalCommentSetting[],
	features: readonly AccountFeatureState[]
): Map<string, boolean> {
	const engagementByAccount = new Map<string, AccountFeatureState>();
	for (const feature of features) {
		if (feature.feature === 'engagement') {
			engagementByAccount.set(feature.social_account_id, feature);
		}
	}
	const choices = new Map<string, boolean>();
	for (const setting of settings) {
		if (!setting.supported) continue;
		const engagement = engagementByAccount.get(setting.social_account_id);
		const engagementUndecided =
			!engagement || !engagement.stored_exists || engagement.source === 'connect_default';
		const useNewAccountDefault = !setting.stored_exists && engagementUndecided;
		choices.set(
			setting.social_account_id,
			useNewAccountDefault ? Boolean(setting.default_enabled_for_new) : Boolean(setting.enabled)
		);
	}
	return choices;
}
