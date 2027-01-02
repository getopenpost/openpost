import type { CrosspostRule, SocialAccount } from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatRelativeTime } from '#lib/relative-time.ts';
import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
import type { AutomationStatus } from '#lib/workflows/automation-row.svelte';

/** An account as people know it. Empty for one that was removed. */
export function accountName(account: SocialAccount | undefined): string {
	if (!account) return '';
	return (
		formatSocialAccountName(account.account_username, account.platform, account.alias) ||
		getPlatformName(account.platform)
	);
}

/** "@ana (Bluesky)", kept in one piece inside right-to-left sentences. */
function namedAccount(account: SocialAccount): string {
	const name = accountName(account);
	const network = getPlatformName(account.platform);
	return `\u2068${name === network ? name : m.copies_account_named({ name, network })}\u2069`;
}

/** "LinkedIn and X". Accounts of the rule on one network are told apart by their names. */
function destinationNames(
	ids: readonly string[],
	from: SocialAccount | undefined,
	accounts: readonly SocialAccount[]
): string {
	const found = ids.map((id) => accounts.find((account) => account.id === id));
	const sharesNetwork = (account: SocialAccount) =>
		[from, ...found].filter(
			(other) => other && getPlatformKey(other.platform) === getPlatformKey(account.platform)
		).length > 1;
	const names = found.map((account) =>
		!account
			? m.copies_a_removed_account()
			: sharesNetwork(account)
				? namedAccount(account)
				: getPlatformName(account.platform)
	);
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(new Set(names));
}

type Choice = Pick<CrosspostRule, 'origin_account_id' | 'destination_account_ids' | 'ask_first'>;

/** What a choice of accounts means, in one sentence. Empty until both sides are chosen. */
export function copySentence(choice: Choice, accounts: readonly SocialAccount[]): string {
	const from = accounts.find(({ id }) => id === choice.origin_account_id);
	if (!choice.destination_account_ids.length) return '';
	const sentence = {
		account: from ? namedAccount(from) : m.copies_a_removed_account(),
		destinations: destinationNames(choice.destination_account_ids, from, accounts)
	};
	return choice.ask_first ? m.copies_sentence_ask(sentence) : m.copies_sentence(sentence);
}

/** The account a rule copies from, with its network where the name alone fits more than one. */
export function copyRuleAccount(rule: CrosspostRule, accounts: readonly SocialAccount[]): string {
	const from = accounts.find(({ id }) => id === rule.origin_account_id);
	if (!from) return m.copies_a_removed_account();
	const name = accountName(from);
	const shared = accounts.some((other) => other.id !== from.id && accountName(other) === name);
	return shared ? namedAccount(from) : name;
}

export const copyRuleName = (rule: CrosspostRule, accounts: readonly SocialAccount[]): string =>
	m.copies_from({ account: copyRuleAccount(rule, accounts) });

/** Whether new posts are noticed, since when, and what helps when they are not. */
export function copyRuleStatus(rule: CrosspostRule): AutomationStatus {
	switch (rule.state) {
		case 'watching':
			return {
				text: rule.last_checked_at
					? m.copies_watching_checked({ time: formatRelativeTime(rule.last_checked_at) })
					: m.copies_watching(),
				tone: 'quiet'
			};
		case 'off':
			return { text: m.copies_off(), tone: 'quiet' };
		case 'paused':
			return { text: rule.state_message || m.workflows_paused(), tone: 'attention' };
		case 'reconnect':
			return {
				text: rule.state_message || m.copies_reconnect(),
				tone: 'failed',
				action: m.common_reconnect_account(),
				href: resolveAppPath(
					`/settings?tab=accounts&account_id=${encodeURIComponent(rule.origin_account_id)}`
				)
			};
		case 'unavailable':
			return { text: rule.state_message || m.copies_unavailable(), tone: 'failed' };
	}
}
