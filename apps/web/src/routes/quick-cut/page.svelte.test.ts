import { page } from '$app/state';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { CloudVideoProjectRepository } from '#lib/video-editor/cloud/project-repository.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import QuickCut from './+page.svelte';

afterEach(() => {
	cleanup();
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it('stops after the converted-project lookup if the user leaves Quick Cut', async () => {
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL('https://example.com/quick-cut?project=old')
	);
	workspaceCtx.currentWorkspace = {
		id: 'studio',
		name: 'Studio',
		organization_id: 'owner',
		organization_name: 'Team',
		organization_role: 'owner',
		avatar_url: '',
		color: '',
		role: 'editor',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		created_at: '2026-09-01T10:00:00Z',
		sso_required: false,
		sso_authenticated: true,
		sso_identity_linked: true,
		review_only_access: false
	};
	const pending = Promise.withResolvers<never>();
	const get = vi
		.spyOn(CloudVideoProjectRepository.prototype, 'get')
		.mockRejectedValue(new Error('Missing'))
		.mockReturnValueOnce(pending.promise);
	const screen = await render(QuickCut);
	expect(get).toHaveBeenCalledOnce();
	await screen.unmount();
	pending.reject(new Error('No conversion yet'));
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(get).toHaveBeenCalledOnce();
});
