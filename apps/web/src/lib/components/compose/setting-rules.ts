import type { components } from '#lib/api/types.js';
import type { ComposerSettings } from '#lib/components/compose/modes.ts';

type SettingDefinition = components['schemas']['SettingDefinition'];
type SettingCondition = components['schemas']['SettingCondition'];
export type SettingNotice = components['schemas']['SettingNotice'];

// Mirrors the server's settingConditionMatches so the composer shows the same
// rules the server enforces.
function conditionMatches(condition: SettingCondition, values: ComposerSettings): boolean {
	const value = values[condition.key];
	const present = value !== undefined && value !== null && String(value).trim() !== '';
	switch (condition.operator) {
		case 'present':
			return present;
		case 'absent':
			return !present;
		case 'equals':
			return present && String(value) === String(condition.value);
		case 'not_equals':
			return !present || String(value) !== String(condition.value);
		case 'in':
			return Array.isArray(condition.value) && condition.value.map(String).includes(String(value));
	}
}

/** Every condition matches (dependencies). */
export function conditionsMet(
	conditions: SettingCondition[] | null | undefined,
	values: ComposerSettings
): boolean {
	return (conditions ?? []).every((condition) => conditionMatches(condition, values));
}

/** At least one condition matches (disabled_when). */
function anyConditionMatches(
	conditions: SettingCondition[] | null | undefined,
	values: ComposerSettings
): boolean {
	return (conditions ?? []).some((condition) => conditionMatches(condition, values));
}

/** Why the setting cannot be turned on right now, or '' when it can. */
export function settingDisabledReason(
	setting: SettingDefinition,
	values: ComposerSettings
): string {
	if (!anyConditionMatches(setting.disabled_when, values)) return '';
	return setting.disabled_reason ?? '';
}

export function settingIsDisabled(setting: SettingDefinition, values: ComposerSettings): boolean {
	return anyConditionMatches(setting.disabled_when, values);
}

/** Why a choice cannot be selected right now, or undefined when it can. */
export function optionDisabledReason(
	setting: SettingDefinition,
	option: string,
	values: ComposerSettings
): string | undefined {
	return (setting.option_rules ?? []).find(
		(rule) => rule.value === option && anyConditionMatches(rule.disabled_when, values)
	)?.reason;
}

/** A boolean setting is on but none of the settings it requires is. */
export function requiresAnyOfUnmet(setting: SettingDefinition, values: ComposerSettings): boolean {
	if (!setting.requires_any_of?.length || values[setting.key] !== true) return false;
	return !setting.requires_any_of.some((key) => values[key] === true);
}

export function visibleNotices(
	notices: SettingNotice[] | null | undefined,
	placement: SettingNotice['placement'],
	values: ComposerSettings
): SettingNotice[] {
	return (notices ?? []).filter(
		(notice) => notice.placement === placement && conditionsMet(notice.dependencies, values)
	);
}

interface NoticeSegment {
	text: string;
	url?: string;
}

/** Splits notice text so the first occurrence of each link label becomes a link. */
export function noticeSegments(notice: SettingNotice): NoticeSegment[] {
	const matches = (notice.links ?? [])
		.map((link) => ({ ...link, index: notice.text.indexOf(link.label) }))
		.filter((link) => link.label && link.index >= 0)
		.sort((a, b) => a.index - b.index);
	const segments: NoticeSegment[] = [];
	let cursor = 0;
	for (const link of matches) {
		if (link.index < cursor) continue;
		if (link.index > cursor) segments.push({ text: notice.text.slice(cursor, link.index) });
		segments.push({ text: link.label, url: link.url });
		cursor = link.index + link.label.length;
	}
	if (cursor < notice.text.length) segments.push({ text: notice.text.slice(cursor) });
	return segments;
}

export interface DestinationNotice {
	id: string;
	accountId: string;
	notice: SettingNotice;
}

/** Notices for each destination whose current settings match their dependencies. */
export function destinationNotices(
	accountIds: string[],
	noticesByAccount: Record<string, { notices?: SettingNotice[] | null } | undefined>,
	valuesByAccount: Record<string, ComposerSettings>,
	placement: SettingNotice['placement']
): DestinationNotice[] {
	return accountIds.flatMap((accountId) =>
		visibleNotices(
			noticesByAccount[accountId]?.notices,
			placement,
			valuesByAccount[accountId] ?? {}
		).map((notice) => ({
			id: `${accountId}:${notice.key}`,
			accountId,
			notice
		}))
	);
}

/** Whether notices come from more than one destination and need an account prefix. */
export function noticesSpanAccounts(notices: DestinationNotice[]): boolean {
	return new Set(notices.map((item) => item.accountId)).size > 1;
}
