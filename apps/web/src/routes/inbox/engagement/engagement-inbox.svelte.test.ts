import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { inboxQueryKeys, openPostQueryDefaults } from '@openpost/query-catalog';
import type { Workspace } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import { inboxQueryAPI } from '#lib/query/inbox.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import EngagementInbox from './engagement-inbox.svelte';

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

function renderInbox() {
	const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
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
