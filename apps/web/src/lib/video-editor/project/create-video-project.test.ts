import { afterEach, expect, it, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import { createVideoProjectOnce } from './project-operations';

afterEach(() => vi.restoreAllMocks());

it('asks for the same cloud project again when the answer to the first press was lost', async () => {
	const made = new Map<string, string>();
	let loseAnswer = true;
	// Like the server: an id it already knows returns the project it made.
	// SAFETY: The mock answers the one route this test calls with the fields the repository reads.
	vi.spyOn(client, 'POST').mockImplementation((async (
		_path: string,
		{ body }: { body: { id: string; name: string; document: object } }
	) => {
		made.set(body.id, body.name);
		if (loseAnswer) throw new TypeError('Failed to fetch');
		const at = '2026-12-01T00:00:00Z';
		return {
			data: { ...body, head_revision: 1, created_at: at, updated_at: at },
			response: new Response(null, { status: 200 })
		};
	}) as never);

	const create = createVideoProjectOnce();
	const video = {
		name: 'Launch',
		settings: { width: 1080, height: 1920, fps: 30 },
		storage: 'cloud' as const,
		workspaceId: 'ws-1'
	};
	await expect(create(video)).rejects.toThrow('Failed to fetch');
	loseAnswer = false;
	const id = await create(video);
	expect([...made.keys()]).toEqual([id]);

	expect(await create(video)).not.toBe(id);
	await create({ ...video, name: 'Another' });
	expect([...made.values()]).toEqual(['Launch', 'Launch', 'Another']);
});
