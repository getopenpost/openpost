import { describe, expect, it } from 'vitest';
import {
	publicationAppUrl,
	publicationDeleteKind,
	publicationMenuEntries,
	publicationProviderUrl
} from './post-menu';

const noop = () => {};
const options = {
	canEdit: true,
	onOpen: noop,
	onDuplicate: noop,
	onRepeat: noop,
	onCopyLink: noop,
	onDelete: noop
};
const ids = (entries: ReturnType<typeof publicationMenuEntries>) => entries.map((e) => e.id);

describe('publicationProviderUrl', () => {
	it('returns the permalink of the first delivered destination of a published post', () => {
		expect(
			publicationProviderUrl({
				status: 'published',
				// SAFETY: publicationProviderUrl reads only each rendition's external_url.
				renditions: [{ id: 'a' }, { id: 'b', external_url: 'https://x.test/1' }] as never
			})
		).toBe('https://x.test/1');
	});

	it('ignores permalinks on posts that are not published', () => {
		expect(
			publicationProviderUrl({
				status: 'failed',
				// SAFETY: the menu reads only each rendition's external_url.
				renditions: [{ id: 'a', external_url: 'https://x.test/1' }] as never
			})
		).toBeUndefined();
	});
});

describe('publicationAppUrl', () => {
	it('joins the origin and the resolved app path', () => {
		expect(publicationAppUrl('https://app.test', '/base/publications/p%201')).toBe(
			'https://app.test/base/publications/p%201'
		);
	});
});

describe('publicationDeleteKind', () => {
	it.each([
		['draft', true, 'delete'],
		['scheduled', true, 'delete'],
		['failed', true, 'delete'],
		['published', true, 'remove'],
		['publishing', true, null],
		['draft', false, null]
	])('%s with canEdit=%s gives %s', (status, canEdit, expected) => {
		expect(publicationDeleteKind({ status }, canEdit)).toBe(expected);
	});
});

describe('publicationMenuEntries', () => {
	it('lists open, duplicate, repeat, copy link, then delete last behind a separator', () => {
		expect(ids(publicationMenuEntries({ status: 'scheduled', renditions: [] }, options))).toEqual([
			'open',
			'duplicate',
			'repeat',
			'copy-link',
			'before-delete',
			'delete'
		]);
	});

	it('labels a published post link as a post link and never offers delete while publishing', () => {
		const published = publicationMenuEntries(
			{
				status: 'published',
				// SAFETY: the menu reads only each rendition's external_url.
				renditions: [{ id: 'a', external_url: 'https://x.test/1' }] as never
			},
			options
		);
		const link = published.find((e) => e.id === 'copy-link');
		expect(link?.kind === 'item' && link.label).toMatch(/post link/i);
		expect(
			ids(publicationMenuEntries({ status: 'publishing', renditions: [] }, options))
		).not.toContain('delete');
	});

	it('hides duplicate and delete for read-only viewers and keeps extras after copy link', () => {
		const entries = publicationMenuEntries(
			{ status: 'failed', renditions: [] },
			{
				...options,
				canEdit: false,
				extra: [{ kind: 'item', id: 'report', label: 'Report', run: noop }]
			}
		);
		expect(ids(entries)).toEqual(['open', 'copy-link', 'report']);
	});

	it('requires a destination and a settled post to repeat', () => {
		const repeat = publicationMenuEntries({ status: 'draft', renditions: [] }, options).find(
			(e) => e.id === 'repeat'
		);
		expect(repeat?.kind === 'item' && repeat.disabled && repeat.reason).toBeTruthy();
		expect(
			ids(publicationMenuEntries({ status: 'publishing', renditions: [] }, options))
		).not.toContain('repeat');
	});

	it('disables duplicate with a reason while a copy is running', () => {
		const duplicate = publicationMenuEntries(
			{ status: 'draft', renditions: [] },
			{ ...options, duplicating: true }
		).find((e) => e.id === 'duplicate');
		expect(duplicate?.kind === 'item' && duplicate.disabled && duplicate.reason).toBeTruthy();
	});
});

describe('a failed post', () => {
	const failed = (state: string) =>
		publicationMenuEntries(
			{
				status: 'failed',
				// SAFETY: the menu reads only these fields of each destination.
				renditions: [
					{ id: 'live', status: 'published', delivery: { state: 'live' } },
					{ id: 'x', status: 'failed', error_action: 'edit', delivery: { state } }
				] as never
			},
			options
		);
	const copy = (state: string) => failed(state).find((entry) => entry.id === 'duplicate');

	it('opens to read, and offers to correct what was refused instead of a full copy', () => {
		expect(failed('rejected')[0]).toMatchObject({ label: 'View' });
		expect(copy('rejected')).toMatchObject({ label: 'Edit and retry', disabled: false });
	});

	it('offers no correction where the post may already be live', () => {
		expect(copy('ambiguous')).toMatchObject({ disabled: true });
	});
});
