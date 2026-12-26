import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { formatBytes } from '#lib/byte-size.ts';
import type { components } from '#lib/api/types.js';

export type ValidationIssue = components['schemas']['ValidationIssue'];

export interface ComposerIssue {
	id: string;
	message: string;
	severity: 'error' | 'warning';
	code?: string;
	accountId?: string;
	targetLabel?: string;
	recoveryHref?: string;
	provider?: string;
	field?: string;
	segmentId?: string;
	scopeId?: string;
	mediaId?: string;
	/** Where a problem with the whole post is fixed, when it has no account or post of its own. */
	place?: 'accounts' | 'text';
}

export interface ComposerIssueDestination {
	accountId: string;
	provider: string;
	label: string;
}

export interface TargetedComposerIssue {
	id: string;
	message: string;
	severity?: 'error' | 'warning';
	code?: string;
	accountId: string;
	targetLabel: string;
	recoveryHref?: string;
	provider?: string;
	field?: string;
	segmentId?: string;
	scopeId?: string;
	mediaId?: string;
}

const textLimitIssueCodes = new Set(['text_too_long', 'dynamic_text_limit']);

export function isTextLimitIssue(issue: Pick<ComposerIssue, 'code'>): boolean {
	return Boolean(issue.code && textLimitIssueCodes.has(issue.code));
}

/** Every account can lack the same file, so one missing file may be a question about the post. */
function asksForMedia(issue: Pick<ComposerIssue, 'code'>): boolean {
	return issue.code === 'media_required';
}

export function isAccountSpecificIssue(issue: ValidationIssue): boolean {
	return !asksForMedia(issue) && concernsAccounts(issue);
}

function concernsAccounts(issue: ValidationIssue): boolean {
	return Boolean(
		issue.social_account_id ||
		issue.provider?.trim() ||
		issue.profile?.trim() ||
		issue.output_profile?.trim()
	);
}

/** Two accounts of one network can differ, so the network decides only when no account is named. */
export function issueConcernsAccount(
	issue: ValidationIssue,
	account: Pick<ComposerIssueDestination, 'accountId' | 'provider'>
): boolean {
	if (issue.social_account_id) return issue.social_account_id === account.accountId;
	return issue.provider?.trim().toLowerCase() === account.provider.trim().toLowerCase();
}

export function uniqueIssueMessages(messages: Array<string | null | undefined>): string[] {
	const normalized = messages
		.map((message) => message?.trim())
		.filter((message): message is string => Boolean(message));
	return Array.from(new Set(normalized));
}

const imageSizeParameters = z.object({
	size_bytes: z.number().finite().nonnegative(),
	max_size_bytes: z.number().finite().positive()
});

function issueMessage(issue: ValidationIssue): string {
	if (issue.code !== 'media_size') return issue.message;
	const parameters = imageSizeParameters.safeParse(issue.parameters);
	if (!parameters.success) return issue.message;
	const options = {
		base: 'si',
		locale: getLocaleTag(),
		maximumFractionDigits: 2
	} satisfies Parameters<typeof formatBytes>[1];
	const size = formatBytes(parameters.data.size_bytes, options);
	const limit = formatBytes(parameters.data.max_size_bytes, options);
	return size && limit ? m.compose_image_size_limit({ size, limit }) : issue.message;
}

const issueLocation = ['segmentId', 'scopeId', 'field', 'mediaId'] as const;

/**
 * The same problem can arrive twice: from the account's capabilities with its exact place, and
 * from validation without one. Only the more exact report stays.
 */
function repeatsIssue(issue: ComposerIssue, other: ComposerIssue, otherIsEarlier: boolean) {
	if (issueLocation.some((key) => issue[key] && issue[key] !== other[key])) return false;
	if (!issue.accountId && other.accountId) return true;
	return otherIsEarlier || issueLocation.some((key) => !issue[key] && other[key]);
}

export type LocalBlocker = Pick<ComposerIssue, 'message' | 'place'>;

export function composerIssues(
	localErrors: LocalBlocker[],
	validationIssues: ValidationIssue[],
	destinations: ComposerIssueDestination[] = [],
	targetedIssues: TargetedComposerIssue[] = []
): ComposerIssue[] {
	const issues: ComposerIssue[] = localErrors.map(({ message, place }, index) => ({
		id: `local-${index}-${message}`,
		message,
		severity: 'error',
		place
	}));
	for (const issue of targetedIssues) {
		issues.push({
			...issue,
			severity: issue.severity ?? 'error'
		});
	}
	for (const issue of validationIssues) {
		if (issue.severity === 'info') continue;
		const matching = concernsAccounts(issue)
			? destinations.filter((destination) => issueConcernsAccount(issue, destination))
			: [];
		const targets =
			matching.length > 0
				? matching
				: [{ accountId: '', provider: issue.provider ?? '', label: issue.provider ?? '' }];
		for (const target of targets) {
			issues.push({
				id: `${issue.code}-${target.accountId}-${issue.segment_id ?? ''}-${issue.scope_id ?? ''}-${issue.field ?? ''}-${issue.media_id ?? ''}-${issue.message}`,
				message: issueMessage(issue),
				severity: issue.severity === 'warning' ? 'warning' : 'error',
				code: issue.code,
				accountId: target.accountId || undefined,
				targetLabel: target.label || undefined,
				provider: issue.provider || undefined,
				field: issue.field || undefined,
				segmentId: issue.segment_id || undefined,
				scopeId: issue.scope_id || undefined,
				mediaId: issue.media_id || undefined
			});
		}
	}
	return askOnceForMedia(issues, destinations).filter(
		(issue, index, all) =>
			!all.some(
				(other, otherIndex) =>
					otherIndex !== index &&
					other.message === issue.message &&
					other.severity === issue.severity &&
					(other.accountId === issue.accountId || !issue.accountId) &&
					repeatsIssue(issue, other, otherIndex < index)
			)
	);
}

/**
 * A file that every account lacks is missing from the post, so it is asked for once. When only
 * some lack it, each of them keeps its own report.
 */
function askOnceForMedia(
	issues: ComposerIssue[],
	destinations: ComposerIssueDestination[]
): ComposerIssue[] {
	if (destinations.length < 2) return issues;
	const lacking = new Map<string, Set<string>>();
	for (const issue of issues.filter(asksForMedia)) {
		const accounts = lacking.get(issue.message) ?? new Set();
		if (issue.accountId) accounts.add(issue.accountId);
		lacking.set(issue.message, accounts);
	}
	const asked = new Set<string>();
	return issues.flatMap((issue) => {
		if (!asksForMedia(issue) || lacking.get(issue.message)?.size !== destinations.length)
			return [issue];
		if (asked.has(issue.message)) return [];
		asked.add(issue.message);
		const { id, message, severity, code } = issue;
		return [{ id, message, severity, code, place: 'text' as const }];
	});
}
