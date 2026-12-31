import { expect, it, vi } from 'vitest';
import { client, type Workspace } from '#lib/api/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { queryClient } from '#lib/query/client.ts';
import { renderOptionMedia } from './visuals.ts';
import type { PublicationPostOption } from './client.ts';

it('skips the export if the builder closes during design creation', async () => {
	const controller = new AbortController();
	// SAFETY: this test only needs one destination with a design.
	const option = {
		destinations: [{ account_id: 'account', media: { document: {} } }]
	} as PublicationPostOption;
	// SAFETY: the design boundary only reads the workspace id.
	workspaceCtx.currentWorkspace = { id: 'ws' } as Workspace;
	const post = vi.fn().mockResolvedValue({
		data: { id: 'design', revision: 1, workspace_id: 'ws' },
		response: new Response()
	});
	vi.spyOn(client, 'POST').mockImplementation(post);
	try {
		const work = renderOptionMedia('ws', option, undefined, controller.signal);
		expect(post).toHaveBeenCalledWith('/screenshot-templates/designs', expect.anything());
		controller.abort();
		await expect(work).rejects.toMatchObject({ name: 'AbortError' });
		expect(post).toHaveBeenCalledOnce();
	} finally {
		vi.restoreAllMocks();
		queryClient.clear();
		workspaceCtx.currentWorkspace = null;
	}
});
