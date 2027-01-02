import type { CrosspostRule, CrosspostRuleInput } from '@openpost/query-catalog';

/** Everything a person chooses. The hashtag is kept without its #. */
export type CopyChoices = Required<CrosspostRuleInput>;

export const plainTag = (tag: string) => tag.trim().replace(/^#+/, '');

/** What a rule says now, as the body that saves it again. */
export function copyRuleInput(rule: CrosspostRule): CopyChoices {
	return {
		origin_account_id: rule.origin_account_id,
		destination_account_ids: rule.destination_account_ids,
		enabled: rule.enabled,
		ask_first: rule.ask_first,
		delay_minutes: rule.delay_minutes,
		only_tag: plainTag(rule.only_tag ?? ''),
		skip_phrase: rule.skip_phrase ?? ''
	};
}

/** Publishing at once and asking nothing is what most people want from the first rule. */
export const newCopyRule = (from = ''): CopyChoices => ({
	origin_account_id: from,
	destination_account_ids: [],
	enabled: true,
	ask_first: false,
	delay_minutes: 0,
	only_tag: '',
	skip_phrase: ''
});

const same = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

/** Lays what a person changed since `opened` over a version someone else saved meanwhile. */
export function keepChoices(
	typed: CopyChoices,
	opened: CopyChoices,
	latest: CopyChoices
): CopyChoices {
	const pick = <K extends keyof CopyChoices>(key: K): CopyChoices[K] =>
		same(typed[key], opened[key]) ? latest[key] : typed[key];
	return {
		origin_account_id: pick('origin_account_id'),
		destination_account_ids: pick('destination_account_ids'),
		enabled: pick('enabled'),
		ask_first: pick('ask_first'),
		delay_minutes: pick('delay_minutes'),
		only_tag: pick('only_tag'),
		skip_phrase: pick('skip_phrase')
	};
}
