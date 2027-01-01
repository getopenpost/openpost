import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from '$app/state';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import {
	createGuestImageEditorDesign,
	deleteGuestImageEditorDesign
} from '#lib/image-editor/local-persistence.ts';
import { queryClient } from '#lib/query/client.ts';
import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import Design from './+page.svelte';
import '../../layout.css';

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
	auth.clearLocal();
});

it('stops after a failed automatic import until the user retries', async ({ onTestFinished }) => {
	const local = await createGuestImageEditorDesign(
		{
			key: 'custom',
			name: 'Square',
			width_px: 200,
			height_px: 200,
			default_format: 'png',
			profiles: []
		},
		'Local design'
	);
	onTestFinished(() => deleteGuestImageEditorDesign(local.id));
	vi.spyOn(page, 'params', 'get').mockReturnValue({ id: local.id });
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL(`https://example.com/image-editor/${local.id}?import=1`)
	);
	await auth.setUser({
		...userProfileDefaults,
		id: 'editor',
		username: 'editor',
		email: 'editor@example.com',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: '2026-09-01T10:00:00Z'
	});
	// SAFETY: migration reads only the initialized workspace id and its edit access.
	workspaceCtx.currentWorkspace = { id: 'ws', can_edit: true } as Workspace;
	vi.spyOn(workspaceCtx, 'initialize').mockResolvedValue();
	vi.spyOn(imageEditorQueryAPI, 'getConfig').mockResolvedValue({
		enabled: true,
		presets: [],
		schema_version: 1,
		background_model_base_url: ''
	});
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockResolvedValue({ data: [], response: new Response() })
	);
	const post = vi
		.spyOn(client, 'POST')
		.mockRejectedValueOnce(new Error('Import failed'))
		.mockReturnValue(new Promise(() => {}));
	const screen = await render(
		Design,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.poll(() => post.mock.calls.length).toBeGreaterThan(0);
	await expect
		.element(screen.getByText('OpenPost could not move this design into your workspace.'), {
			timeout: 2000
		})
		.toBeVisible();
	expect(post).toHaveBeenCalledOnce();
	await screen.getByRole('button', { name: 'Try again' }).click();
	await expect.poll(() => post.mock.calls.length).toBe(2);
});
