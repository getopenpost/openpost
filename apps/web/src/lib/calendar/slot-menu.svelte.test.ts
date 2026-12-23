import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import type { Publication } from './calendar-item.ts';
import Fixture from './slot-menu.fixture.svelte';

const draft = (id: string, source_text: string, extra: Partial<Publication> = {}) => ({
	id,
	workspace_id: 'slots',
	status: 'draft',
	revision: 3,
	title: '',
	source_text,
	created_at: '2099-07-01T09:00:00Z',
	updated_at: '2099-07-01T09:00:00Z',
	segments: [],
	media: [],
	renditions: [{ id: `${id}-x`, platform: 'x', social_account_id: 'x' }],
	...extra
});

function drafts(items: ReturnType<typeof draft>[]) {
	// SAFETY: the menu reads only the fields each draft sets here.
	vi.spyOn(queryAPI, 'listActivityPublications').mockResolvedValue({
		items,
		total: items.length,
		nextCursor: ''
	} as never);
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

const slot = page.getByRole('button', { name: 'Free slot' });

it('schedules a chosen draft for the free time from the keyboard', async () => {
	drafts([
		draft('unfinished', 'Nowhere to go', { renditions: [], updated_at: '2099-07-09T09:00:00Z' }),
		draft('ready', 'Kiln news'),
		draft('dated', 'Already planned', { scheduled_at: '2099-08-01T09:00:00Z' })
	]);
	// SAFETY: the menu reads only the outcome of each item.
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValue({ data: [{ publication_id: 'ready', state: 'scheduled' }] } as never);
	const oncreate = vi.fn();
	render(Fixture, { oncreate });
	await expect
		.poll(() => vi.mocked(queryAPI.listActivityPublications).mock.settledResults[0]?.type)
		.toBe('fulfilled');

	slot.element().focus();
	await userEvent.keyboard('{Enter}');
	const options = page.getByRole('menuitem');
	await expect.element(options.nth(0)).toHaveAccessibleName('New post');
	await expect.element(options.nth(1)).toHaveAccessibleName('Kiln news X');
	await expect.element(options.nth(2)).toHaveAccessibleName('Nowhere to go No account chosen');
	expect(options.elements()).toHaveLength(3);
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(page.getByRole('menuitem', { name: /Kiln news/ })).toHaveFocus();
	await userEvent.keyboard('{Enter}');

	await expect.poll(() => post.mock.calls.length).toBe(1);
	// Noon in New York is 16:00 UTC in July.
	expect(post.mock.calls[0]).toMatchObject([
		'/publications/batch-schedule/confirm',
		{
			body: {
				workspace_id: 'slots',
				items: [
					{
						publication_id: 'ready',
						expected_revision: 3,
						scheduled_at: '2099-07-21T16:00:00.000Z'
					}
				]
			}
		}
	]);
	expect(oncreate).not.toHaveBeenCalled();
	await expect.element(slot).toHaveFocus();
});

it('goes straight to a new post when no draft is waiting', async () => {
	drafts([]);
	const oncreate = vi.fn();
	render(Fixture, { oncreate });
	await expect
		.poll(() => vi.mocked(queryAPI.listActivityPublications).mock.settledResults[0]?.type)
		.toBe('fulfilled');
	await slot.click();
	expect(oncreate).toHaveBeenCalledOnce();
	expect(page.getByRole('menu').elements()).toHaveLength(0);
});
