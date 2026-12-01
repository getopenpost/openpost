import type { components } from '#lib/api/types.js';
import type { ComposerSettings } from '#lib/components/compose/modes.ts';
import { conditionsMet } from '#lib/components/compose/setting-rules.ts';

type SettingDefinition = components['schemas']['SettingDefinition'];
type ResolvedAccountCapability = components['schemas']['ResolvedAccountCapability'];

export interface RequiredDestinationField {
	accountId: string;
	setting: SettingDefinition;
}

export function activeRequiredDestinationFields(
	accountIds: string[],
	resolvedByAccount: Record<string, ResolvedAccountCapability>,
	valuesByAccount: Record<string, ComposerSettings>
): RequiredDestinationField[] {
	return accountIds.flatMap((accountId) => {
		const capability = resolvedByAccount[accountId];
		const values = valuesByAccount[accountId] ?? {};
		const seen = new Set<string>();
		return (capability?.setting_groups ?? []).flatMap((group) =>
			(group.settings ?? [])
				.filter((setting) => {
					if (!setting.required || setting.scope === 'media_item' || seen.has(setting.key))
						return false;
					if (!conditionsMet(setting.dependencies, values)) return false;
					seen.add(setting.key);
					return true;
				})
				.map((setting) => ({ accountId, setting }))
		);
	});
}

export function requiredFieldIsMissing(
	setting: SettingDefinition,
	values: ComposerSettings
): boolean {
	const value = values[setting.key];
	if (setting.type === 'boolean') return value !== true;
	return value === undefined || value === null || String(value).trim() === '';
}
