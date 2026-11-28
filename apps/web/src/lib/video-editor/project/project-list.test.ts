import { describe, expect, it } from 'vitest';
import {
	DEFAULT_PROJECT_LIST_FILTER,
	filterProjectEntries,
	formatRelativeTime,
	formatShortDate,
	type ProjectListEntry
} from './project-list';

const entries: ProjectListEntry[] = [
	{
		id: 'a',
		storage: 'local',
		name: 'Launch teaser',
		updatedAt: 100,
		width: 1080,
		height: 1920,
		fps: 30
	},
	{ id: 'b', storage: 'cloud', name: 'Board update', updatedAt: 300 },
	{
		id: 'c',
		storage: 'cloud',
		name: 'Tutorial',
		updatedAt: 200,
		width: 1920,
		height: 1080,
		fps: 60
	}
];

describe('filterProjectEntries', () => {
	it('mixes cloud and local projects, most recently edited first', () => {
		const ids = filterProjectEntries(entries, DEFAULT_PROJECT_LIST_FILTER).map((entry) => entry.id);
		expect(ids).toEqual(['b', 'c', 'a']);
	});

	it('combines search, storage and frame rate filters', () => {
		const filter = {
			...DEFAULT_PROJECT_LIST_FILTER,
			storage: 'cloud' as const,
			fps: '60'
		};
		expect(filterProjectEntries(entries, filter).map((entry) => entry.id)).toEqual(['c']);
		const search = { ...DEFAULT_PROJECT_LIST_FILTER, query: '  LAUNCH ' };
		expect(filterProjectEntries(entries, search).map((entry) => entry.id)).toEqual(['a']);
	});

	it('sorts by canvas size with unknown sizes last', () => {
		const filter = {
			...DEFAULT_PROJECT_LIST_FILTER,
			sort: 'resolution' as const
		};
		expect(filterProjectEntries(entries, filter).map((entry) => entry.id)).toEqual(['c', 'a', 'b']);
	});
});

describe('dates', () => {
	it('formats the default video date in the reader locale', () => {
		const date = new Date(2026, 10, 28);
		expect(formatShortDate(date, 'en-GB')).toBe('28 Nov');
		expect(formatShortDate(date, 'de-DE')).toBe('28. Nov.');
	});

	it('describes age relative to now', () => {
		const now = Date.UTC(2026, 10, 28, 12);
		expect(formatRelativeTime(now - 2 * 24 * 60 * 60 * 1000, now, 'en')).toBe('2 days ago');
		expect(formatRelativeTime(now - 24 * 60 * 60 * 1000, now, 'en')).toBe('yesterday');
		expect(formatRelativeTime(now - 10_000, now, 'en')).toBe('this minute');
	});
});
