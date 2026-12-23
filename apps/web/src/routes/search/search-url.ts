import type { FindingKind, WorkspaceSearch } from '@openpost/query-catalog';
import { findingKinds } from '#lib/search/labels.ts';

const periods = { week: 7, month: 30, year: 365 } as const;
export type Period = keyof typeof periods | 'any';

export interface SearchChoices {
	text: string;
	kind: FindingKind | 'all';
	network: string;
	period: Period;
	sort: 'best' | 'newest';
}

const isPeriod = (value: string | null): value is Period =>
	Boolean(value && Object.hasOwn(periods, value));

/** The address holds every choice, so a search can be kept, sent and gone back to. */
export function readChoices(params: Pick<URLSearchParams, 'get'>): SearchChoices {
	const period = params.get('period');
	return {
		text: params.get('q') ?? '',
		kind: findingKinds.find((kind) => kind === params.get('kind')) ?? 'all',
		network: params.get('network') ?? '',
		period: isPeriod(period) ? period : 'any',
		sort: params.get('sort') === 'newest' ? 'newest' : 'best'
	};
}

export function choicesPath(choices: SearchChoices): string {
	const params = new URLSearchParams();
	if (choices.text.trim()) params.set('q', choices.text.trim());
	if (choices.kind !== 'all') params.set('kind', choices.kind);
	if (choices.network) params.set('network', choices.network);
	if (choices.period !== 'any') params.set('period', choices.period);
	if (choices.sort !== 'best') params.set('sort', choices.sort);
	const query = params.toString();
	return query ? `/search?${query}` : '/search';
}

/** Whole days, so asking again within one hour uses the answer already here. */
export function searchFor(choices: SearchChoices, now: number): WorkspaceSearch {
	const hour = 3_600_000;
	const from =
		choices.period === 'any'
			? undefined
			: new Date(Math.floor(now / hour) * hour - periods[choices.period] * 24 * hour).toISOString();
	return { text: choices.text, platform: choices.network || undefined, from, sort: choices.sort };
}
