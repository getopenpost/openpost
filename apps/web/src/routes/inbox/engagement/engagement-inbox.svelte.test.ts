import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { inboxQueryKeys, openPostQueryDefaults } from '@openpost/query-catalog';
import { client as api, type Workspace } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import { inboxQueryAPI } from '#lib/query/inbox.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import EngagementInbox from './engagement-inbox.svelte';

type EngagementItem = components['schemas']['EngagementItem'];
type EngagementSyncState = components['schemas']['EngagementSyncState'];

const workspace: Workspace = {
	id: 'ws-inbox',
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

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

function connectOneAccount() {
	vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([
		{
			id: 'acc-1',
			platform: 'x',
			account_id: 'x-1',
			account_username: 'openpost',
			account_avatar_url: '',
			slug: 'openpost',
			publishing_backend: 'native',
			instance_url: '',
			is_active: true,
			grant_destination_count: 1,
			shared_grant: false,
			messages_enabled: false,
			messaging_supported: false,
			thread_replies_supported: true
		}
	]);
	vi.spyOn(featureQueryAPI, 'listAccountFeatures').mockResolvedValue([]);
}

function renderInbox(client = new QueryClient({ defaultOptions: openPostQueryDefaults })) {
	client.setQueryData(inboxQueryKeys.summary(workspace.id), {
		unread_comments: 0,
		unread_conversations: 0
	});
	render(
		EngagementInbox,
		{ workspaceId: workspace.id },
		{ wrapper: QueryClientProvider, wrapperProps: { client } }
	);
}

it('defers loading publications for the post filter until the combobox opens', async () => {
	workspaceCtx.currentWorkspace = workspace;

	vi.spyOn(inboxQueryAPI, 'listEngagement').mockResolvedValue({
		items: [],
		total: 0,
		next_cursor: '',
		sync_states: [],
		triage_enabled: false
	});
	const listPublications = vi.spyOn(inboxQueryAPI, 'listPublications').mockResolvedValue({
		items: [],
		nextCursor: ''
	});
	connectOneAccount();
	renderInbox();

	await expect.element(page.getByRole('button', { name: 'Filters' })).toBeVisible();
	expect(listPublications).not.toHaveBeenCalled();

	await page.getByRole('button', { name: 'Filters' }).click();
	expect(listPublications).not.toHaveBeenCalled();

	await page.getByRole('combobox', { name: 'All posts' }).click();
	await vi.waitFor(() => expect(listPublications).toHaveBeenCalledTimes(1));
});

it.each([
	{ readItems: 0, title: 'No comments or replies yet', explains: true },
	{ readItems: 3, title: "You're all caught up", explains: false }
])(
	'an empty Unread view says "$title" when $readItems items were read before',
	async ({ readItems, title, explains }) => {
		workspaceCtx.currentWorkspace = workspace;
		vi.spyOn(inboxQueryAPI, 'listEngagement').mockImplementation(async (_, filters) => ({
			items: [],
			total: filters.unreadOnly ? 0 : readItems,
			next_cursor: '',
			sync_states: [],
			triage_enabled: false
		}));
		connectOneAccount();
		renderInbox();

		await expect.element(page.getByRole('heading', { name: title })).toBeVisible();
		await expect
			.element(page.getByText(/Older comments aren’t imported/))
			.toHaveLength(explains ? 1 : 0);
		await expect
			.element(page.getByRole('button', { name: 'Show all activity' }))
			.toHaveLength(explains ? 0 : 1);
	}
);

function syncState(fields: Partial<EngagementSyncState>): EngagementSyncState {
	// SAFETY: The Inbox reads only these fields of a feed's state.
	return {
		id: 'state',
		feed: 'comments',
		workspace_id: workspace.id,
		rendition_id: '',
		social_account_id: 'acc-1',
		platform: 'x',
		status: 'ok',
		error_code: '',
		error_message: '',
		created_at: '2026-09-01T10:00:00Z',
		updated_at: '2026-09-01T10:00:00Z',
		...fields
	} as EngagementSyncState;
}

function listComment(fields: Partial<EngagementItem>, sync_states: EngagementSyncState[] = []) {
	workspaceCtx.currentWorkspace = workspace;
	vi.spyOn(inboxQueryAPI, 'listEngagement').mockResolvedValue({
		items: [
			// SAFETY: The list reads only these fields of a comment.
			{
				id: 'comment-1',
				workspace_id: workspace.id,
				social_account_id: 'acc-1',
				platform: 'linkedin',
				author_name: '',
				author_handle: '',
				author_avatar_url: '',
				body: 'What time do you open?',
				created_at: '2026-09-01T10:00:00Z',
				...fields
			} as EngagementItem
		],
		total: 1,
		next_cursor: '',
		sync_states,
		triage_enabled: false
	});
	connectOneAccount();
	renderInbox();
}

it.each([
	{ platform: 'linkedin', author_handle: '', name: 'LinkedIn member' },
	{ platform: 'youtube', author_handle: '', name: 'Someone on YouTube' },
	{ platform: 'mastodon', author_handle: '@ana@example.social', name: '@ana@example.social' }
])('calls a $platform commenter without a name "$name"', async ({ name, ...item }) => {
	listComment(item);
	await expect.element(page.getByText(name, { exact: true }).first()).toBeVisible();
	await expect.element(page.getByText('User', { exact: true })).not.toBeInTheDocument();
});

it('says what a missing permission is for, and when X is read next', async () => {
	const at = (hours: number) => new Date(Date.now() + hours * 3_600_000 + 60_000).toISOString();
	listComment({ platform: 'x', author_name: 'Clara Nunes' }, [
		syncState({
			id: 'mentions',
			feed: 'mentions',
			platform: 'mastodon',
			status: 'permission_required'
		}),
		syncState({ id: 'replies', feed: 'replies', last_success_at: at(-3), next_sync_at: at(2) })
	]);
	await page.getByRole('button', { name: 'Collection issues (1)' }).click();
	await expect.element(page.getByText('Reconnect Mastodon to see mentions')).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Reconnect account' })).toBeVisible();
	await expect.element(page.getByTestId('x-reply-times')).not.toBeInTheDocument();
	await userEvent.keyboard('{Escape}');
	await page.getByRole('button', { name: 'Filters' }).click();
	await page.getByText('All networks').click();
	await page.getByRole('option', { name: 'X', exact: true }).click();
	await expect
		.element(page.getByTestId('x-reply-times'))
		.toHaveTextContent('Replies on X were last read 2 hours ago. Next read in 2 hours.');
});

it('drops a comment that is not spam from the spam list and keeps its conversation open', async () => {
	await page.viewport(1280, 800);
	workspaceCtx.currentWorkspace = workspace;
	let spam = true;
	vi.spyOn(inboxQueryAPI, 'listEngagement').mockImplementation(async (_, filters) => {
		const comment = {
			id: 'comment-1',
			workspace_id: workspace.id,
			social_account_id: 'acc-1',
			platform: 'bluesky',
			kind: 'comment',
			author_name: 'Jo',
			author_handle: '',
			author_avatar_url: '',
			body: 'Try my promotion',
			can_reply: true,
			created_at: '2026-09-01T10:00:00Z',
			triage: { suspected_spam: spam, needs_reply: false }
			// SAFETY: The Inbox reads only these fields of a comment.
		} as EngagementItem;
		const items = spam || filters.triageFilter !== 'suspected_spam' ? [comment] : [];
		return {
			items,
			total: items.length,
			next_cursor: '',
			sync_states: [],
			triage_enabled: true
		};
	});
	// The detail is late, so the page has only what the list gave it.
	vi.spyOn(inboxQueryAPI, 'getEngagement').mockReturnValue(new Promise(() => {}));
	const saved = Promise.withResolvers<void>();
	vi.spyOn(api, 'PUT').mockImplementation(async () => {
		await saved.promise;
		spam = false;
		return { data: undefined, response: new Response(null, { status: 204 }) };
	});
	connectOneAccount();
	renderInbox(queryClient);

	await page.getByRole('button', { name: 'Filters' }).click();
	await page.getByRole('button', { name: 'Comment labels' }).click();
	await page.getByRole('option', { name: 'Suspected spam' }).click();
	await userEvent.keyboard('{Escape}');
	const row = page.getByRole('button', { name: /Jo.*Try my promotion/ });
	await expect.element(row).toBeVisible();
	const conversation = document.querySelector('[data-inbox-conversation]');
	const notSpam = page.getByRole('button', { name: 'Not spam' });
	await notSpam.click();
	await expect.element(notSpam).toBeDisabled();
	await expect.element(page.getByText('Sending')).not.toBeInTheDocument();

	saved.resolve();
	await expect.element(row).not.toBeInTheDocument();
	await expect.element(page.getByText('Spam flag removed')).toBeVisible();
	expect(conversation?.isConnected).toBe(true);
	expect(conversation?.textContent).toContain('Try my promotion');
});
