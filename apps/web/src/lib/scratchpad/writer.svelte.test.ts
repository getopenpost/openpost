import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { workspaceCtx, type WorkspaceSwitchGuard } from '#lib/stores/workspace.svelte.ts';
import { client } from '#lib/api/client.ts';
import Writer from './writer.svelte';
import '../../routes/layout.css';

it('flushes the note before a workspace switch and blocks the switch on failure', async () => {
	const item = {
		id: 'note',
		workspace_id: 'ws',
		revision: 1,
		text: 'Initial thought',
		created_at: '2026-03-20T12:00:00Z',
		updated_at: '2026-03-20T12:00:00Z',
		planned_date: '',
		draft_text: '',
		source_url: '',
		source_author: '',
		source_excerpt: '',
		reference_ids: [],
		media_ids: [],
		voice_profile_id: ''
	};
	let guard: WorkspaceSwitchGuard | undefined;
	const put = vi
		.fn()
		.mockRejectedValueOnce(new Error('offline'))
		.mockResolvedValueOnce({
			data: { ...item, revision: 2, text: 'Keep this thought' },
			response: new Response()
		});
	vi.spyOn(client, 'PUT').mockImplementation(put);
	vi.spyOn(workspaceCtx, 'registerWorkspaceSwitchGuard').mockImplementation((callback) => {
		guard = callback;
		return () => {
			guard = undefined;
		};
	});
	try {
		// SAFETY: a switch offers both workspace identities to the editor.
		const request = {
			from: { id: 'ws' },
			to: { id: 'next' }
		} as Parameters<WorkspaceSwitchGuard>[0];
		workspaceCtx.currentWorkspace = request.from;
		const screen = await render(Writer, {
			item,
			owner: 'user:ws',
			mode: 'note',
			close: () => {},
			write: () => {}
		});
		await page.getByRole('textbox').first().fill('Keep this thought');
		expect(await guard?.(request)).toBe(false);
		expect(await guard?.(request)).toBe(true);
		expect(put).toHaveBeenLastCalledWith('/scratchpad/{id}', {
			params: { path: { id: 'note' } },
			body: expect.objectContaining({
				workspace_id: 'ws',
				expected_revision: 1,
				text: 'Keep this thought'
			})
		});
		await screen.unmount();
		expect(guard).toBeUndefined();
	} finally {
		vi.restoreAllMocks();
		workspaceCtx.currentWorkspace = null;
	}
});
