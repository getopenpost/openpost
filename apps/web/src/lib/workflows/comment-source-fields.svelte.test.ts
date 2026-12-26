import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { page } from 'vitest/browser';
import type { SocialAccount } from '@openpost/query-catalog';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import CommentSourceFields from './comment-source-fields.svelte';
import type { Source } from './api';

const workspace: Workspace = {
	id: 'studio',
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-01-01T00:00:00Z',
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

const accounts: SocialAccount[] = [
	{
		id: 'page',
		slug: 'page',
		platform: 'facebook',
		account_id: 'page',
		account_username: 'studio',
		account_avatar_url: '',
		instance_url: '',
		is_active: true,
		thread_replies_supported: false,
		messaging_supported: false,
		messages_enabled: false,
		grant_destination_count: 0,
		shared_grant: false
	}
];

function reel(id: string, body: string, at: string) {
	return {
		id,
		workspace_id: 'studio',
		title: 'Post',
		source_text: 'Shared text',
		actual_run_at: at,
		renditions: [
			{
				id: `version-${id}`,
				social_account_id: 'page',
				status: 'published',
				output_profile: 'facebook.reel',
				segments: [{ body, title: '' }]
			}
		]
	};
}

function source(version = ''): Source {
	return {
		kind: 'comment_received',
		account_ids: ['page'],
		post_scope: 'selected',
		rendition_ids: version ? [version] : []
	};
}

const inApp = { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } };

/** Answers the list as the server does: recent posts by account, or one post by version. */
function serve(posts: {
	recent?: ReturnType<typeof reel>[];
	byVersion?: ReturnType<typeof reel>[];
}) {
	vi.spyOn(client, 'GET').mockImplementation(async (_path, ...request) => {
		const asked = JSON.stringify(request);
		const recent =
			asked.includes('"activity_bucket":"published"') &&
			asked.includes('"social_account_id":"page"');
		const data = asked.includes('"rendition_id"') ? posts.byVersion : recent && posts.recent;
		// SAFETY: The picker reads only the fields of `reel`.
		return { data: data || [], response: new Response() } as never;
	});
}

beforeEach(() => {
	workspaceCtx.currentWorkspace = workspace;
});

afterEach(() => {
	queryClient.clear();
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it("lists one account's posts by their own words, date and format", async () => {
	serve({ recent: [reel('one', 'How we ship on Fridays', '2026-12-20T10:00:00Z')] });
	const onchange = vi.fn();
	await render(CommentSourceFields, { source: source(), accounts, onchange }, inApp);

	await page.getByRole('combobox', { name: 'Post or Reel' }).click();
	const option = page.getByRole('option', { name: /How we ship on Fridays/ });
	await expect.element(option).toHaveTextContent(/Dec 20.* · reel/);
	await option.click();
	expect(onchange).toHaveBeenLastCalledWith(
		expect.objectContaining({ rendition_ids: ['version-one'], post_ids: [] })
	);
});

it('names a chosen post that is older than the list', async () => {
	serve({ byVersion: [reel('old', 'Our first launch', '2024-03-02T10:00:00Z')] });
	await render(
		CommentSourceFields,
		{ source: source('version-old'), accounts, onchange: vi.fn() },
		inApp
	);
	await expect
		.element(page.getByRole('combobox', { name: 'Post or Reel' }))
		.toHaveTextContent('Our first launch');
});

it('says when the chosen post is gone', async () => {
	serve({});
	await render(
		CommentSourceFields,
		{ source: source('version-deleted'), accounts, onchange: vi.fn() },
		inApp
	);
	await expect
		.element(page.getByText('The chosen post no longer exists. Choose another one.'))
		.toBeVisible();
	await expect
		.element(page.getByRole('combobox', { name: 'Post or Reel' }))
		.toHaveTextContent('Select post');
});
