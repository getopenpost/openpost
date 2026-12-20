import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import { workflowDraftCreation } from './api';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import RepeatPostDialog from './repeat-post-dialog.svelte';
import '../../routes/layout.css';

const workspace: Workspace = {
	id: 'workspace-a',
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

it('retries a lost Repeat this post create until the interval changes', async () => {
	workspaceCtx.currentWorkspace = workspace;
	const post = vi.fn().mockRejectedValue(new Error('Response lost'));
	vi.spyOn(client, 'POST').mockImplementation(post);
	const props = {
		post: {
			id: 'publication-1',
			workspace_id: workspace.id,
			title: 'Launch update',
			creation_preset: 'post',
			intent: 'post',
			content_profile: '',
			created_at: '2026-09-01T10:00:00Z',
			created_by: 'user-1',
			creation_source: 'web' as const,
			source_text: 'We shipped it.',
			metadata: {},
			media: [],
			segments: [],
			renditions: [],
			repost_override: { mode: 'inherit' as const },
			random_delay_inherited: true,
			random_delay_minutes: 0,
			revision: 1,
			status: 'draft',
			updated_at: '2026-09-01T10:00:00Z'
		},
		onclose: vi.fn()
	};
	const screen = await render(RepeatPostDialog, props);
	const save = page.getByRole('button', { name: 'Create workflow draft' });
	await save.click();
	await screen.rerender({ ...props, post: { ...props.post, title: 'Updated display title' } });
	await save.click();
	await page.getByLabelText('How often').click();
	await page.getByRole('option', { name: 'Every day' }).click();
	await save.click();

	expect(post).toHaveBeenCalledTimes(3);
	const [first, retry, edited] = post.mock.calls;
	expect(first[0]).toBe('/workflows');
	const key = first[1].params.header['Idempotency-Key'];
	expect(key).toBeTruthy();
	expect(retry).toEqual(first);
	expect(edited[1].params.header['Idempotency-Key']).not.toBe(key);
	expect(edited[1].body.definition.source.interval_minutes).toBe(1440);
});

it('starts a new blank workflow after success or a session change', async () => {
	workspaceCtx.currentWorkspace = workspace;
	let actor = 'user-a';
	const restore = registerQueryAuthorizationBoundary({
		captureIdentity: () => ({ userID: actor, epoch: 1 }),
		isIdentityCurrent: (identity) => identity?.userID === actor,
		settleUnauthorized: vi.fn()
	});
	try {
		const create = workflowDraftCreation();
		const post = vi
			.fn()
			.mockRejectedValueOnce(new Error('Response lost'))
			.mockResolvedValue({ data: { id: 'draft' }, response: new Response() });
		vi.spyOn(client, 'POST').mockImplementation(post);
		await expect(create(workspace.id)).rejects.toThrow('Response lost');
		actor = 'user-b';
		await create(workspace.id);
		await create(workspace.id);
		expect(post).toHaveBeenCalledTimes(3);
		const keys = post.mock.calls.map(([, request]) => request.params.header['Idempotency-Key']);
		expect(new Set(keys).size).toBe(3);
	} finally {
		restore();
	}
});
