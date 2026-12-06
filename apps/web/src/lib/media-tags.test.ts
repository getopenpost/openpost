import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaQueryKeys, type MediaTagList } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import {
	createMediaTag,
	MediaTagWorkspaceMismatchError,
	updateMediaTagItems,
	type MediaTag
} from './media-tags';

const mocks = { post: vi.fn(), patch: vi.fn(), put: vi.fn() };

describe('media tag mutations', () => {
	beforeEach(() => {
		queryClient.clear();
		mocks.post.mockReset();
		mocks.patch.mockReset();
		mocks.put.mockReset();
		vi.spyOn(client, 'POST').mockImplementation(mocks.post);
		vi.spyOn(client, 'PATCH').mockImplementation(mocks.patch);
		vi.spyOn(client, 'PUT').mockImplementation(mocks.put);
	});

	afterEach(() => {
		registerQueryAuthorizationBoundary(undefined);
		vi.restoreAllMocks();
	});

	it('creates a tag through the API after cancelling a stale tag read', async () => {
		const queryKey = mediaQueryKeys.tags('workspace-1');
		let readSignal: AbortSignal | undefined;
		const staleRead = queryClient
			.fetchQuery({
				queryKey,
				queryFn: async ({ signal }) => {
					readSignal = signal;
					await new Promise<void>((resolve) => {
						signal.addEventListener('abort', () => resolve(), { once: true });
					});
					return tagList(tagFixture('tag-stale', 'Stale'));
				}
			})
			.catch(() => undefined);
		await vi.waitFor(() => expect(readSignal).toBeInstanceOf(AbortSignal));
		const created = tagFixture('tag-new', 'Launch');
		mocks.post.mockResolvedValue({
			data: created,
			response: new Response(null, { status: 201 })
		});

		await expect(createMediaTag('workspace-1', 'Launch')).resolves.toEqual(created);
		await staleRead;

		expect(mocks.post).toHaveBeenCalledWith('/media/tags', {
			body: { workspace_id: 'workspace-1', name: 'Launch' }
		});
		expect(readSignal?.aborted).toBe(true);
		expect(queryClient.getQueryData<MediaTagList>(queryKey)?.tags).toEqual([created]);
		expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
	});

	it('rejects a tag response from another Workspace without changing the cache', async () => {
		const queryKey = mediaQueryKeys.tags('workspace-1');
		const original = tagFixture('tag-1', 'Before');
		queryClient.setQueryData(queryKey, tagList(original));
		mocks.post.mockResolvedValue({
			data: { ...tagFixture('tag-2', 'Wrong'), workspace_id: 'workspace-2' },
			response: new Response(null, { status: 201 })
		});

		await expect(createMediaTag('workspace-1', 'Wrong')).rejects.toBeInstanceOf(
			MediaTagWorkspaceMismatchError
		);
		expect(queryClient.getQueryData<MediaTagList>(queryKey)?.tags).toEqual([original]);
	});

	it("does not invalidate the next actor's Media cache after assignment cancellation settles", async () => {
		let currentIdentity = { userID: 'user-a', epoch: 1 };
		const unregister = registerQueryAuthorizationBoundary({
			captureIdentity: () => currentIdentity,
			isIdentityCurrent: (identity) =>
				identity?.userID === currentIdentity.userID && identity.epoch === currentIdentity.epoch,
			settleUnauthorized: vi.fn()
		});
		const tagKey = mediaQueryKeys.tags('workspace-1');
		const mediaKey = mediaQueryKeys.list('workspace-1', {});
		const cancellation = deferred<void>();
		const cancelSpy = vi
			.spyOn(queryClient, 'cancelQueries')
			.mockImplementationOnce(() => cancellation.promise);
		mocks.put.mockResolvedValue({
			data: { count: 1 },
			response: new Response(null, { status: 200 })
		});

		const mutation = updateMediaTagItems('workspace-1', 'tag-1', ['media-1'], 'add');
		await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled());

		currentIdentity = { userID: 'user-b', epoch: 2 };
		queryClient.clear();
		const currentTags = tagList(tagFixture('actor-b-tag', 'Current actor'));
		const currentMedia = { media: [], total: 0 };
		queryClient.setQueryData(tagKey, currentTags);
		queryClient.setQueryData(mediaKey, currentMedia);
		cancellation.resolve();

		await expect(mutation).resolves.toBe(1);
		expect(queryClient.getQueryData(tagKey)).toEqual(currentTags);
		expect(queryClient.getQueryData(mediaKey)).toEqual(currentMedia);
		expect(queryClient.getQueryState(tagKey)?.isInvalidated).toBe(false);
		expect(queryClient.getQueryState(mediaKey)?.isInvalidated).toBe(false);
		cancelSpy.mockRestore();
		unregister();
	});
});

function tagFixture(id: string, name: string): MediaTag {
	return {
		id,
		workspace_id: 'workspace-1',
		name,
		item_count: 0,
		created_at: '2026-09-01T10:00:00Z'
	};
}

function tagList(...tags: MediaTag[]): MediaTagList {
	return { tags, can_edit: true };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
