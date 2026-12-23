import type { Finding, FindingGroup } from '@openpost/query-catalog';
import { normalize } from '#lib/components/command-palette/palette-score.ts';

/** Where a result opens. */
export function findingPath(finding: Finding): string {
	const id = encodeURIComponent(finding.id);
	switch (finding.kind) {
		case 'post':
			return `/publications/${id}`;
		case 'message':
			return finding.message?.type === 'direct'
				? `/inbox/messages?conversation=${encodeURIComponent(finding.message.conversation_id ?? '')}`
				: `/inbox/engagement?item=${id}`;
		case 'note':
			return `/ideate#scratch-${id}`;
		case 'link':
			return `/analytics/links/${id}`;
		case 'media':
			return `/media?item=${id}&name=${encodeURIComponent(finding.title)}`;
		default:
			return `/accounts?account_id=${id}`;
	}
}

export const findingKey = (finding: Finding) => `found:${finding.kind}:${finding.id}`;

export const quoteText = (finding: Finding) => finding.excerpt.map(({ text }) => text).join('');

/** The results that also hold every word typed so far, so typing on never shows a stale one. */
export function narrowFindings(groups: readonly FindingGroup[], text: string): FindingGroup[] {
	const words = normalize(text)
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
	return groups.flatMap((group) => {
		const results = group.results.filter((finding) => {
			const held = normalize(
				[finding.title, quoteText(finding), finding.message?.handle ?? ''].join(' ')
			);
			return words.every((word) => held.includes(word));
		});
		return results.length ? [{ ...group, results }] : [];
	});
}

/**
 * A new answer around the rows someone is already choosing from: those stay where they are,
 * and anything new goes below them.
 */
export function joinFindings(
	shown: readonly FindingGroup[],
	answer: readonly FindingGroup[]
): FindingGroup[] {
	const kept = shown.map((group) => {
		const next = answer.find(({ kind }) => kind === group.kind);
		if (!next) return group;
		const ids = new Set(group.results.map(({ id }) => id));
		return {
			...next,
			results: [...group.results, ...next.results.filter(({ id }) => !ids.has(id))]
		};
	});
	const kinds = new Set(shown.map(({ kind }) => kind));
	return [...kept, ...answer.filter(({ kind }) => !kinds.has(kind))];
}
