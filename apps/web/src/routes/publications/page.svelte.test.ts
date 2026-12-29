import '../layout.css';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { toast } from 'svelte-sonner';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import {
	openPostQueryDefaults,
	openPostQueryKeys,
	type Publication
} from '@openpost/query-catalog';
import { queryClient as cache } from '#lib/query/client.ts';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { publicationView } from '#lib/stores/publication-view.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { DraftSelection } from './draft-selection.svelte.ts';
import { PostCommands } from './post-commands.svelte.ts';
import { postItem } from './post-item.ts';
import { dismissFailure } from './post-moves.ts';
import PublicationsPage from './+page.svelte';

const workspace: Workspace = {
	id: 'ws-posts',
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-09-01T10:00:00Z',
	organization_id: '',
	organization_name: '',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};

function makeScheduledPost(id: string, title: string): Publication {
	return {
		id,
		workspace_id: workspace.id,
		created_by: 'user-1',
		title,
		intent: 'post',
		creation_preset: 'post',
		creation_source: 'web',
		content_profile: 'text',
		source_text: title,
		status: 'scheduled',
		revision: 1,
		scheduled_at: '2027-01-15T10:00:00Z',
		random_delay_minutes: 0,
		random_delay_inherited: true,
		metadata: {},
		created_at: '2026-09-01T10:00:00Z',
		updated_at: '2026-09-01T10:00:00Z',
		renditions: [],
		segments: [],
		media: [],
		repost_override: { mode: 'inherit' }
	};
}

afterEach(() => {
	document.documentElement.classList.remove('dark');
	document.documentElement.removeAttribute('dir');
	document.documentElement.style.removeProperty('font-size');
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it('loads Posts tab counts in a single list request instead of five', async () => {
	publicationView.rememberListTab('scheduled');
	workspaceCtx.currentWorkspace = workspace;

	const listActivityPublications = vi
		.spyOn(queryAPI, 'listActivityPublications')
		.mockResolvedValue({
			items: [makeScheduledPost('pub-1', 'Upcoming launch note')],
			total: 2,
			nextCursor: '',
			bucketCounts: {
				scheduled: 2,
				published: 9,
				failed: 1,
				draft: 3
			}
		});
	vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);

	render(
		PublicationsPage,
		{},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient({ defaultOptions: openPostQueryDefaults }) }
		}
	);

	await expect.element(page.getByText('Upcoming launch note')).toBeVisible();
	expect(listActivityPublications).toHaveBeenCalledTimes(1);
	expect(listActivityPublications.mock.calls[0]?.[1]).toBe('scheduled');

	const tabs = page.getByRole('tablist');
	await expect.element(tabs.getByRole('tab', { name: 'Scheduled' })).toHaveTextContent('2');
	await expect.element(tabs.getByRole('tab', { name: 'Failed' })).toHaveTextContent('1');
	await expect.element(tabs.getByRole('tab', { name: 'Drafts' })).toHaveTextContent('3');
});

function renderDrafts(titles: string[]) {
	publicationView.rememberListTab('drafts');
	workspaceCtx.currentWorkspace = workspace;
	const drafts = titles.map((title, i) => ({
		...makeScheduledPost('draft-' + i, title),
		status: 'draft',
		scheduled_at: undefined,
		revision: i + 1
	}));
	vi.spyOn(queryAPI, 'listActivityPublications').mockImplementation(
		async (_workspace, _bucket, filter) => {
			const items = drafts.filter((post) => post.title?.includes(filter.search ?? ''));
			return {
				items,
				total: items.length,
				nextCursor: '',
				bucketCounts: { draft: drafts.length, scheduled: 0, published: 0, failed: 0 }
			};
		}
	);
	vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
	const queryClient = new QueryClient({ defaultOptions: openPostQueryDefaults });
	render(
		PublicationsPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	return { drafts, queryClient };
}

const button = (name: string) => page.getByRole('button', { name, exact: true });

it('keeps a whole emoji at the menu label boundary', async () => {
	const prefix = 'Our December workshop in Lisbon, day 1 ';
	renderDrafts([prefix + '👩🏽‍💻 and a look at the new studio']);
	await expect
		.element(
			page.getByRole('button', { name: /^Actions for Our December workshop in Lisbon, day 1 👩🏽‍💻/ })
		)
		.toBeInTheDocument();
});

it('does not roll back a newer list when dismissing a failure is refused', async () => {
	workspaceCtx.currentWorkspace = workspace;
	const post = { ...makeScheduledPost('a', 'Workshop'), status: 'failed' };
	const key = openPostQueryKeys.publications.activity(
		workspace.id,
		'failed',
		{ limit: 40, cursor: '' },
		''
	);
	const pending = Promise.withResolvers<{ response: Response; error: { detail: string } }>();
	const dismiss = vi.spyOn(client, 'POST').mockReturnValue(pending.promise);
	vi.spyOn(ui, 'invalidatePublications').mockImplementation(() => {});
	cache.setQueryData(key, { pages: [{ items: [post] }], pageParams: [''] });
	try {
		const started = dismissFailure(post);
		await vi.waitFor(() => expect(dismiss).toHaveBeenCalledOnce());
		expect(cache.getQueryData(key)).toMatchObject({ pages: [{ items: [] }] });
		const fresh = { pages: [{ items: [{ ...post, revision: 2 }] }], pageParams: [''] };
		cache.setQueryData(key, fresh);
		pending.resolve({
			response: new Response(null, { status: 409 }),
			error: { detail: 'Changed' }
		});
		await started;
		expect(cache.getQueryData(key)).toEqual(fresh);
	} finally {
		cache.clear();
	}
});

it('keeps the next delete target when a fast delete finishes late', async () => {
	workspaceCtx.currentWorkspace = workspace;
	const commands = new PostCommands(() => {});
	const first = { ...makeScheduledPost('a', 'One'), status: 'draft' };
	const second = { ...first, id: 'b', title: 'Two' };
	const pending = Promise.withResolvers<{ response: Response }>();
	const remove = vi.spyOn(client, 'DELETE').mockReturnValue(pending.promise);
	commands.deleting = first;
	const started = commands.delete();
	const repeated = commands.delete();
	commands.deleting = second;
	pending.resolve({ response: new Response() });
	await Promise.all([started, repeated]);
	expect(remove).toHaveBeenCalledOnce();
	expect(commands.deleting?.id).toBe('b');
});

it('does not follow a retry into a different workspace', async () => {
	workspaceCtx.currentWorkspace = workspace;
	const follow = vi.fn();
	const commands = new PostCommands(follow);
	const pending = Promise.withResolvers<{ response: Response }>();
	const retry = vi.spyOn(client, 'POST').mockReturnValue(pending.promise);
	const post = postItem(makeScheduledPost('late', 'Workshop'));
	const started = commands.retry(post, [
		// SAFETY: Only the address of the failed destination is sent with a retry.
		{ social_account_id: 'photo', target_key: 'feed' } as (typeof post.destinations)[number]
	]);
	workspaceCtx.currentWorkspace = { ...workspace, id: 'other' };
	commands.reset();
	pending.resolve({ response: new Response() });
	await started;
	expect(retry).toHaveBeenCalledOnce();
	expect(follow).not.toHaveBeenCalled();
});

it('clears the previous workspace search before reading the next one', async () => {
	renderDrafts(['Spring market']);
	const search = page.getByRole('searchbox');
	await search.fill('Spring');
	await expect.element(page.getByText('Spring market')).toBeVisible();
	workspaceCtx.currentWorkspace = { ...workspace, id: 'other' };
	await vi.waitFor(() =>
		expect(
			vi.mocked(queryAPI.listActivityPublications).mock.calls.some(([id]) => id === 'other')
		).toBe(true)
	);
	expect(
		vi
			.mocked(queryAPI.listActivityPublications)
			.mock.calls.filter(([id]) => id === 'other')
			.map(([, , filters]) => filters.search || '')
	).toEqual(['']);
	await expect.element(search).toHaveValue('');
});

it('limits a selection to 100 and lets people replace or retain individual picks', () => {
	const selection = new DraftSelection();
	const ids = Array.from({ length: 101 }, (_, index) => String(index));
	selection.selectMany(ids);
	expect(selection.ids).toEqual(ids.slice(0, 100));
	expect(selection.canPick('100')).toBe(false);
	selection.deselectMany(['4', '7']);
	selection.selectMany(['8', '100']);
	selection.retainOnly(new Set(['4', '8', '100']));
	expect(selection.ids).toEqual(['8', '100']);
	selection.clear();
	expect(selection.active).toBe(false);
	expect(selection.ids).toEqual([]);
});

it('selects only the current search results and keeps the failed draft with its reason', async () => {
	await page.viewport(320, 800);
	const { drafts, queryClient } = renderDrafts(['Spring market', 'Autumn fair', 'Spring prints']);
	const invalidate = vi.spyOn(ui, 'invalidatePublications').mockImplementation(() => {});
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		response: new Response(),
		data: {
			deleted: 1,
			deleted_ids: ['draft-0'],
			failed: [{ id: 'draft-2', code: 'draft_revision_conflict', status: 409, message: 'Changed' }]
		}
	});
	await button('Select drafts').click();
	await button('Select all').click();
	await page.getByRole('searchbox').fill('Spring');
	await expect.element(page.getByText('Autumn fair')).not.toBeInTheDocument();
	await expect.element(button('Delete')).not.toBeInTheDocument();
	await button('Select all').click();
	await expect
		.element(page.getByRole('link', { name: 'Plan on calendar' }))
		.toHaveAttribute('href', '/calendar?plan=draft-0,draft-2');
	await button('Deselect all').click();
	await expect.element(button('Delete')).not.toBeInTheDocument();
	await button('Select all').click();
	await button('Delete').click();
	const dialog = page.getByRole('dialog', { name: 'Delete 2 drafts?' });
	await expect.element(dialog).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog).not.toBeInTheDocument();
	expect(post).not.toHaveBeenCalled();
	await button('Delete').click();
	drafts[2] = { ...drafts[2], revision: 4 };
	await queryClient.invalidateQueries();
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Spring prints');
	await expect.element(page.getByRole('alert')).toHaveTextContent('Changed elsewhere');
	await expect.element(page.getByText('1 selected')).toBeVisible();
	await expect.element(dialog).not.toBeInTheDocument();
	await expect.element(button('Delete')).toHaveFocus();
	expect(post).toHaveBeenCalledExactlyOnceWith('/publications/batch-delete', {
		body: {
			workspace_id: workspace.id,
			confirm: true,
			publications: [
				{ id: 'draft-0', expected_revision: 1 },
				{ id: 'draft-2', expected_revision: 3 }
			]
		}
	});
	expect(invalidate).toHaveBeenCalledOnce();
	const boxes = page.getByRole('checkbox', { name: 'Select post' });
	await expect.element(boxes.first()).not.toBeChecked();
	await expect.element(boxes.last()).toBeChecked();
});

it('deletes a single draft after confirmation and leaves selection mode', async () => {
	await page.viewport(390, 800);
	renderDrafts(['Studio launch']);
	const success = vi.spyOn(toast, 'success');
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		response: new Response(),
		data: { deleted: 1, deleted_ids: ['draft-0'], failed: [] }
	});
	await button('Select drafts').click();
	await button('Select all').click();
	await button('Delete').click();
	const dialog = page.getByRole('dialog', { name: 'Delete 1 draft?' });
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect.element(button('Select drafts')).toBeVisible();
	expect(success).toHaveBeenCalledWith('Draft deleted', expect.anything());
	expect(post).toHaveBeenCalledOnce();
});

it('keeps delete available above the planning limit and ignores late workspace results', async () => {
	await page.viewport(320, 800);
	document.documentElement.classList.add('dark');
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '20px';
	renderDrafts(Array.from({ length: 21 }, (_, i) => 'Market update ' + i));
	const invalidate = vi.spyOn(ui, 'invalidatePublications').mockImplementation(() => {});
	const pending = Promise.withResolvers<{
		response: Response;
		data: { deleted: number; deleted_ids: string[]; failed: never[] };
	}>();
	vi.spyOn(client, 'POST').mockReturnValue(pending.promise);
	await button('Select drafts').click();
	await button('Select all').click();
	await expect.element(page.getByText('You can plan up to 20 drafts at a time.')).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Plan on calendar' }))
		.not.toBeInTheDocument();
	const bar = page.getByRole('group', { name: '21 selected' }).element();
	expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
	await button('Delete').click();
	const dialog = page.getByRole('dialog', { name: 'Delete 21 drafts?' });
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect.element(dialog.getByRole('button', { name: 'Delete' })).toBeDisabled();
	workspaceCtx.currentWorkspace = { ...workspace, id: 'ws-other' };
	await expect.element(dialog).not.toBeInTheDocument();
	pending.resolve({ response: new Response(), data: { deleted: 21, deleted_ids: [], failed: [] } });
	await pending.promise;
	expect(invalidate).not.toHaveBeenCalled();
});
