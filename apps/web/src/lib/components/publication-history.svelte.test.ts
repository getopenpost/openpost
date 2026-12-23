import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { UserFacingError } from '#lib/errors.ts';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import PublicationHistory from './publication-history.svelte';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

it('keeps simultaneous saves in order and lets readers navigate directly to revisions', async () => {
	const save = {
		created_at: '2026-03-02T10:00:00Z',
		workspace_id: 'workspace',
		publication_id: 'post',
		type: 'draft_updated',
		status: 'succeeded',
		summary: 'Publication draft updated',
		actor: { kind: 'system' as const },
		superseded: false
	};
	vi.spyOn(schedulingQueryAPI, 'listPublicationEvents').mockResolvedValue({
		items: [
			{ ...save, id: 'a', type: 'draft_created' },
			{
				...save,
				id: 'edit',
				type: 'edited',
				revision: 2,
				changed_domains: ['content'],
				actor: { kind: 'user', name: 'Aleksandra Wiśniewska-Kowalczyk' }
			},
			{ ...save, id: 'b' },
			{ ...save, id: 'c', status: 'failed', summary: 'Could not save draft' }
		],
		nextCursor: ''
	});

	render(
		PublicationHistory,
		{ workspaceId: 'workspace', publicationId: 'post' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	const rows = page.getByRole('listitem');
	await expect
		.element(rows.filter({ hasText: 'Could not save draft' }))
		.toHaveTextContent('Failed');
	await expect.element(page.getByRole('heading', { name: 'Revision 2' })).toBeVisible();
	const ordered = rows.elements();
	expect(ordered).toHaveLength(4);
	expect(ordered[1].textContent).toContain('Changes to content');
	expect(ordered[1].textContent).toContain('Aleksandra Wiśniewska-Kowalczyk');
	expect(ordered[1].querySelector('time')?.dateTime).toBe(save.created_at);
	const saves = rows.filter({ hasText: 'Draft saved' }).elements();
	expect(saves).toHaveLength(2);
	expect(saves[0]).toBe(ordered[0]);
	expect(saves[1]).toBe(ordered[2]);
	for (const row of saves) {
		expect(row.textContent).toContain('Succeeded');
		expect(row.textContent).toContain('System');
		expect(row.querySelector('time')?.dateTime).toBe(save.created_at);
	}
});

it('keeps visible revisions and retries the failed page of older changes', async () => {
	const edit = (id: string, revision: number, createdAt: string) => ({
		id,
		revision,
		created_at: createdAt,
		workspace_id: 'workspace',
		publication_id: 'post',
		type: 'edited',
		status: 'succeeded',
		summary: 'Publication updated',
		actor: { kind: 'user' as const, name: 'Alex' },
		superseded: false
	});
	const requests = vi
		.spyOn(schedulingQueryAPI, 'listPublicationEvents')
		.mockResolvedValueOnce({
			items: [edit('b', 2, '2026-03-02T10:00:00Z')],
			nextCursor: 'older'
		})
		.mockRejectedValueOnce(new UserFacingError('Older changes unavailable'))
		.mockResolvedValueOnce({
			items: [edit('a', 1, '2026-03-01T10:00:00Z')],
			nextCursor: ''
		});

	render(
		PublicationHistory,
		{ workspaceId: 'workspace', publicationId: 'post' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	await page.getByRole('button', { name: 'Load more' }).click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Older changes unavailable');
	await expect.element(page.getByText('Revision 2')).toBeVisible();
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect.element(page.getByText('Revision 1')).toBeVisible();
	await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
	expect(requests.mock.calls.map(([, , { cursor }]) => cursor)).toEqual(['', 'older', 'older']);
});

it('says what went wrong in an earlier attempt and keeps the code under Delivery details', async () => {
	vi.spyOn(schedulingQueryAPI, 'listPublicationEvents').mockResolvedValue({
		items: [
			{
				id: 'failed',
				created_at: '2026-03-02T10:00:00Z',
				workspace_id: 'workspace',
				publication_id: 'post',
				type: 'failed',
				status: 'failed',
				summary: 'Could not publish to Instagram',
				platform: 'instagram',
				actor: { kind: 'system' as const },
				superseded: true,
				error: {
					kind: 'provider_processing',
					code: 'meta:media_download_failed:1:2207052',
					retryable: false
				}
			}
		],
		nextCursor: ''
	});
	render(
		PublicationHistory,
		{ workspaceId: 'workspace', publicationId: 'post' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	await expect.element(page.getByText('Instagram could not process the media.')).toBeVisible();
	const code = page.getByText('meta:media_download_failed:1:2207052');
	await expect.element(code).not.toBeVisible();
	await page.getByText('Delivery details', { exact: true }).click();
	await expect.element(code).toBeVisible();
});
