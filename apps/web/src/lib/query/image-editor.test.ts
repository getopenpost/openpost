import { afterEach, expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import { imageEditorQueryAPI } from './image-editor';

afterEach(() => {
	vi.restoreAllMocks();
});

it('keeps workspace template previews reachable across cursor pages', async () => {
	const get = vi.spyOn(client, 'GET');
	for (const [id, cursor] of [
		['first', 'older'],
		['last', '']
	]) {
		// SAFETY: Each response provides the workspace and document used by the template reader.
		get.mockResolvedValueOnce({
			data: { templates: [{ id, workspace_id: 'studio', document: { title: id } }] },
			response: new Response(null, { headers: { 'X-Next-Cursor': cursor } })
		} as never);
	}
	const rows = await imageEditorQueryAPI.listTemplates('studio', new AbortController().signal);
	expect(rows.map((row) => row.document.title)).toEqual(['first', 'last']);
	expect(get).toHaveBeenLastCalledWith(
		'/image-editor/templates',
		expect.objectContaining({ params: { query: { workspace_id: 'studio', cursor: 'older' } } })
	);
});
