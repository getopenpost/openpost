import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from '$app/state';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import NewDesign from './+page.svelte';

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

it('does not create a design when a delayed source image finishes loading after leaving', async () => {
	vi.spyOn(page, 'url', 'get').mockReturnValue(
		new URL('https://example.com/image-editor/new?source_media=photo&width=800&height=600')
	);
	// SAFETY: this route reads the id of the initialized workspace.
	workspaceCtx.currentWorkspace = { id: 'ws', can_edit: true } as Workspace;
	vi.spyOn(workspaceCtx, 'initialize').mockResolvedValue();
	vi.spyOn(imageEditorQueryAPI, 'getConfig').mockResolvedValue({
		enabled: true,
		presets: [],
		schema_version: 1,
		background_model_base_url: ''
	});
	vi.spyOn(imageEditorQueryAPI, 'listDesigns').mockResolvedValue({
		designs: [],
		total: 0,
		canEdit: true
	});
	const pending = Promise.withResolvers<[]>();
	const templates = vi.spyOn(imageEditorQueryAPI, 'listTemplates').mockReturnValue(pending.promise);
	const post = vi.spyOn(client, 'POST').mockRejectedValue(new Error('Unexpected create'));
	const screen = await render(
		NewDesign,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.poll(() => templates.mock.calls.length).toBe(1);
	await screen.unmount();
	pending.resolve([]);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(post).not.toHaveBeenCalled();
});
