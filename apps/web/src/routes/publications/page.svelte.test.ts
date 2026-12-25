import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { openPostQueryDefaults, type Publication } from '@openpost/query-catalog';
import type { Workspace } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { publicationView } from '#lib/stores/publication-view.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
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
