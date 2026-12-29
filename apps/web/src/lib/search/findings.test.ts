import type { Finding, FindingGroup } from '@openpost/query-catalog';
import { describe, expect, it, vi } from 'vitest';
import { auth } from '#lib/stores/auth.ts';
import { recentFindings } from './recent-findings.svelte.ts';
import { choicesPath, readChoices, searchFor } from '../../routes/search/search-url.ts';
import { findingPath, joinFindings, narrowFindings } from './findings.ts';

const found = (kind: Finding['kind'], id: string, title = id): Finding => ({
	kind,
	id,
	title,
	place: 'text',
	excerpt: [],
	occurred_at: '2026-12-01T09:00:00Z'
});
const group = (kind: Finding['kind'], ...results: Finding[]): FindingGroup => ({
	kind,
	total: results.length,
	more: false,
	results
});
const ids = (groups: FindingGroup[]) => groups.map(({ results }) => results.map(({ id }) => id));

describe('findings', () => {
	it('forgets a broken recent excerpt before it reaches the palette', () => {
		const identity = vi
			.spyOn(auth, 'captureIdentity')
			.mockReturnValue({ userID: 'reader', epoch: 1 });
		const removeItem = vi.fn();
		vi.stubGlobal('sessionStorage', {
			getItem: () => JSON.stringify([{ ...found('note', 'n'), excerpt: [null] }]),
			removeItem
		});
		try {
			recentFindings.use('studio');
			expect(recentFindings.items).toEqual([]);
			expect(removeItem).toHaveBeenCalledWith('openpost:search:reader:studio');
		} finally {
			recentFindings.use('');
			identity.mockRestore();
		}
	});

	it('opens each kind where it lives', () => {
		const findings: Finding[] = [
			found('post', 'p'),
			{ ...found('message', 'c'), message: { type: 'comment', account_id: 'a', own: false } },
			{
				...found('message', 'd'),
				message: { type: 'direct', conversation_id: 'talk', account_id: 'a', own: false }
			},
			found('note', 'n'),
			found('link', 'l'),
			found('media', 'm', 'a cup & lid.png'),
			found('account', 'a')
		];
		expect(findings.map(findingPath)).toEqual([
			'/publications/p',
			'/inbox/engagement?item=c',
			'/inbox/messages?conversation=talk',
			'/ideas#scratch-n',
			'/analytics/links/l',
			'/media?item=m&name=a%20cup%20%26%20lid.png',
			'/accounts?account_id=a'
		]);
	});

	it('narrows by every word, whatever its accents and case', () => {
		const groups = [
			group('post', found('post', 'a', 'Café mornings'), found('post', 'b', 'Morning walk')),
			group('note', found('note', 'c', 'Cups'))
		];
		expect(ids(narrowFindings(groups, 'CAFE morn'))).toEqual([['a']]);
		expect(narrowFindings(groups, 'kiln')).toEqual([]);
	});

	it('adds new results below the ones on screen', () => {
		const shown = [group('post', found('post', 'a'), found('post', 'b'))];
		const answer = [
			group('media', found('media', 'm')),
			group('post', found('post', 'c'), found('post', 'b'))
		];
		expect(ids(joinFindings(shown, answer))).toEqual([['a', 'b', 'c'], ['m']]);
	});
});

describe('search address', () => {
	it('keeps every choice and leaves out the defaults', () => {
		const path = '/search?q=caf%C3%A9+cup&kind=note&network=x&period=month&sort=newest';
		const choices = readChoices(new URL(path, 'http://a.test').searchParams);
		expect(choices).toEqual({
			text: 'café cup',
			kind: 'note',
			network: 'x',
			period: 'month',
			sort: 'newest'
		});
		expect(choicesPath(choices)).toBe(path);
		const plain = readChoices(new URLSearchParams('kind=wrong&period=toString&sort=up'));
		expect(choicesPath(plain)).toBe('/search');
	});

	it('asks for the same period all through one hour', () => {
		const choices = readChoices(new URLSearchParams('q=cup&period=week'));
		const at = (time: string) => searchFor(choices, Date.parse(time)).from;
		expect(at('2026-12-23T12:05:00Z')).toBe('2026-12-16T12:00:00.000Z');
		expect(at('2026-12-23T12:59:59Z')).toBe('2026-12-16T12:00:00.000Z');
	});
});
