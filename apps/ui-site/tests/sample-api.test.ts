import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { installSampleApi } from '../src/lib/samples/api.ts';
import { inboxSamples } from '../src/lib/samples/inbox.ts';
import { mediaSamples } from '../src/lib/samples/media.ts';
import { publicationSamples } from '../src/lib/samples/publications.ts';

const origin = 'https://ui.example';
const reached: string[] = [];
const before = { window: globalThis.window, location: globalThis.location };

beforeAll(() => {
	const network = async (input: RequestInfo | URL) => {
		reached.push(input instanceof Request ? input.url : String(input));
		return new Response('from the network');
	};
	Object.assign(globalThis, { window: { fetch: network }, location: new URL(origin) });
	installSampleApi([
		{
			'/media/{id}/favorite': {
				patch: ({ params }) => ({ is_favorite: params.id === '../samples/cup.webp?' })
			},
			'/notifications/read': { post: null }
		},
		{
			'/media/tags': { get: { can_edit: true, tags: [] } },
			'/media/{id}/usage': {
				get: ({ params, query }) => ({
					count: Number(query.get('count')),
					usage: [{ id: params.id, kind: 'post', label: 'Post' }]
				})
			}
		},
		inboxSamples,
		publicationSamples
	]);
});
afterAll(() => void Object.assign(globalThis, before));
beforeEach(() => void (reached.length = 0));

const call = (path: string, method = 'GET') => window.fetch(`${origin}/api/v1${path}`, { method });

describe('the sample API', () => {
	test('hands path and query values to the answer', async () => {
		const response = await call('/media/cup/usage?count=3');
		expect(await response.json()).toEqual({
			count: 3,
			usage: [{ id: 'cup', kind: 'post', label: 'Post' }]
		});
	});

	test('decodes a path value that holds slashes', async () => {
		const id = encodeURIComponent('../samples/cup.webp?');
		const response = await call(`/media/${id}/favorite`, 'PATCH');
		expect(await response.json()).toEqual({ is_favorite: true });
	});

	test('answers a call that has nothing to say with an empty 204', async () => {
		const response = await call('/notifications/read', 'POST');
		expect(response.status).toBe(204);
		expect(await response.text()).toBe('');
	});

	test('refuses a request without a sample', async () => {
		const response = await call('/media/tags', 'POST');
		expect(response.status).toBe(409);
		expect((await response.json()).detail).toContain('sample page');
	});

	test('refuses malformed and missing ids without a rejected fetch', async () => {
		for (const path of ['/media/%ZZ/usage', '/publications/missing']) {
			expect((await call(path)).status).toBe(409);
		}
		expect(reached).toEqual([]);
	});

	test('honors cancellation before a sample request can run', async () => {
		const signal = AbortSignal.abort();
		await expect(window.fetch(`${origin}/api/v1/media/tags`, { signal })).rejects.toMatchObject({
			name: 'AbortError'
		});
	});

	test('leaving the inbox cancels the outstanding long poll', async () => {
		const controller = new AbortController();
		const pending = window.fetch(`${origin}/api/v1/inbox/changes?cursor=1`, {
			signal: controller.signal
		});
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
	}, 1000);

	test('keeps every API request in the browser, known or not', async () => {
		await call('/media/tags');
		expect((await call('/unknown')).status).toBe(409);
		await call('/unknown', 'DELETE');
		expect(reached).toEqual([]);
	});

	test('lets other addresses through', async () => {
		const elsewhere = 'https://fonts.example/api/v1/media/tags';
		expect(await (await window.fetch(elsewhere)).text()).toBe('from the network');
		await window.fetch(`${origin}/samples/cup.webp`);
		expect(reached).toEqual([elsewhere, `${origin}/samples/cup.webp`]);
	});
});

test('media usage lists the posts counted in the library', async () => {
	installSampleApi([mediaSamples]);
	const { media } = await (await call('/media?search=green-cup-morning')).json();
	const [cup] = media;
	const { count, usage } = await (await call(`/media/${encodeURIComponent(cup.id)}/usage`)).json();
	expect(count).toBe(cup.usage_count);
	expect(usage).toHaveLength(count);
	expect(usage).toContainEqual(
		expect.objectContaining({ kind: 'publication', publication_id: 'sample-post-moss-restock' })
	);
});
