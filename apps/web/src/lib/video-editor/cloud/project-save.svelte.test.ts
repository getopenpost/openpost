import { afterEach, expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { CloudVideoProjectRepository, type CloudVideoProject } from './project-repository';

afterEach(() => {
	vi.restoreAllMocks();
});

function project(id: string): CloudVideoProject<{ name: string }> {
	return {
		id,
		name: 'Original',
		workspaceId: 'studio',
		headRevision: 3,
		document: { name: 'Original' },
		syncStatus: 'synced',
		attentionReason: '',
		trashedAt: '',
		updatedAt: ''
	};
}
function transport() {
	const sent: string[] = [];
	const status = new Map<string, number>();
	vi.spyOn(client, 'POST').mockImplementation(async (_path, ...args) => {
		// SAFETY: This transport only handles POST /video-projects/{id}/mutations.
		const { id } = (args[0] as { params: { path: { id: string } } }).params.path;
		sent.push(id);
		const code = status.get(id) ?? 200;
		if (!code) throw new Error('Offline');
		const response = new Response(null, { status: code });
		// SAFETY: Only mutation outcomes and error status are consumed here.
		return (
			code === 200
				? { data: { outcome: 'applied', revision: 42 }, response }
				: { error: { detail: 'Failed' }, response }
		) as never;
	});
	return { sent, status };
}
it.each([400, 404, 409, 413, 422])(
	'keeps the document for a copy and retires a %i refusal',
	async (code) => {
		const { sent, status } = transport();
		const head = project(crypto.randomUUID());
		const repo = new CloudVideoProjectRepository('studio');
		status.set(head.id, code);
		await expect(repo.save(head, { name: 'My cut' })).rejects.toMatchObject({
			name: 'CloudVideoProjectConflictError',
			localDocument: { name: 'My cut' }
		});
		expect(head.headRevision).toBe(3);
		await new CloudVideoProjectRepository('studio').flush(head.id);
		expect(sent).toEqual([head.id]);
	}
);
it.each([0, 401, 402, 403, 429, 503])('retries %i only for its own project', async (code) => {
	const { sent, status } = transport();
	const blocked = project(crypto.randomUUID()),
		other = project(crypto.randomUUID());
	const repo = new CloudVideoProjectRepository('studio');
	status.set(blocked.id, code);
	await expect(repo.save(blocked, { name: 'Unsynced' })).rejects.toThrow();
	await repo.save(other, { name: 'Another edit' });
	expect(other.headRevision).toBe(42);
	expect(sent).toEqual([blocked.id, other.id]);
	status.clear();
	await new CloudVideoProjectRepository('studio').flush(blocked.id);
	expect(sent).toEqual([blocked.id, other.id, blocked.id]);
});
it('reports a previously queued edit that can no longer be saved', async () => {
	const { sent, status } = transport();
	const blocked = project(crypto.randomUUID());
	status.set(blocked.id, 503);
	await expect(
		new CloudVideoProjectRepository('studio').save(blocked, { name: 'Unsynced' })
	).rejects.toThrow();
	status.set(blocked.id, 409);
	const reopened = new CloudVideoProjectRepository('studio');
	await expect(reopened.flush(blocked.id)).rejects.toThrow(m.video_editor_project_update_failed());
	await reopened.flush(blocked.id);
	expect(sent).toEqual([blocked.id, blocked.id]);
});

it('reports a refusal even if the next queued edit needs a retry', async () => {
	const { sent, status } = transport();
	const blocked = project(crypto.randomUUID());
	const repo = new CloudVideoProjectRepository('studio');
	status.set(blocked.id, 503);
	await expect(repo.save(blocked, { name: 'First' })).rejects.toThrow();
	await expect(repo.save(blocked, { name: 'Second' })).rejects.toThrow();
	// SAFETY: The first queued edit gets a terminal HTTP response, the next is still offline.
	vi.mocked(client.POST).mockResolvedValueOnce({
		response: new Response(null, { status: 409 }),
		error: {}
	} as never);
	const reopened = new CloudVideoProjectRepository('studio');
	await expect(reopened.flush(blocked.id)).rejects.toThrow(m.video_editor_project_update_failed());
	sent.length = 0;
	status.clear();
	await reopened.flush(blocked.id);
	expect(sent).toEqual([blocked.id]);
});
