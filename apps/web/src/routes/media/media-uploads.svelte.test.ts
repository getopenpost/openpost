import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaQueryKeys } from '@openpost/query-catalog';

const uploadMediaFile = vi.fn();

// The queue is what this checks; a real upload needs a server and storage.
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('#lib/media-upload-client.ts', () => ({
	uploadMediaFile: (...args: unknown[]) => uploadMediaFile(...args)
}));

import { queryClient } from '#lib/query/client.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import { mediaUploads } from './media-uploads.svelte.ts';

const target = { scopeKey: 'actor-1\u0000ws-1', workspaceID: 'ws-1' };
const photo = (name: string) => new File(['photo'], name, { type: 'image/jpeg' });

afterEach(() => {
	uploadMediaFile.mockReset();
	vi.restoreAllMocks();
	queryClient.clear();
});

describe('mediaUploads batch reconciliation', () => {
	it('ignores a late upload receipt after cancellation and releases its preview', async () => {
		const pending = Promise.withResolvers<{ id: string }>();
		uploadMediaFile.mockReturnValue(pending.promise);
		const finished = vi.fn();
		const stop = mediaUploads.listen(target.scopeKey, finished);
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		mediaUploads.add([photo('cancel.jpg')], target);
		const [tile] = mediaUploads.forScope(target.scopeKey);
		mediaUploads.remove(tile.id);
		pending.resolve({ id: 'cancelled' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		stop();
		expect(finished).not.toHaveBeenCalled();
		expect(revoke).toHaveBeenCalledExactlyOnceWith(tile.previewURL);
	});

	it('sends each library only its own receipts when uploads overlap', async () => {
		const other = { scopeKey: 'actor-1\u0000ws-2', workspaceID: 'ws-2' };
		const first = vi.fn();
		const second = vi.fn();
		const stopFirst = mediaUploads.listen(target.scopeKey, first);
		const stopSecond = mediaUploads.listen(other.scopeKey, second);
		try {
			uploadMediaFile
				.mockResolvedValueOnce({ id: 'first' })
				.mockResolvedValueOnce({ id: 'second' });
			mediaUploads.add([photo('first.jpg')], target);
			mediaUploads.add([photo('second.jpg')], other);
			await vi.waitFor(() => expect(mediaUploads.items).toHaveLength(0));
			expect(first).toHaveBeenCalledExactlyOnceWith(['first']);
			expect(second).toHaveBeenCalledExactlyOnceWith(['second']);
		} finally {
			stopFirst();
			stopSecond();
		}
	});

	it('never starts a waiting file under a new login', async () => {
		const unregister = registerQueryAuthorizationBoundary({
			captureIdentity: () => ({ userID: 'actor-1', epoch: 1 }),
			isIdentityCurrent: () => true,
			settleUnauthorized: () => {}
		});
		const pending = Promise.withResolvers<{ id: string }>();
		uploadMediaFile.mockReturnValue(pending.promise);
		mediaUploads.add([photo('one.jpg'), photo('two.jpg'), photo('queued.jpg')], target);
		unregister();
		pending.resolve({ id: 'old-login' });
		await vi.waitFor(() => expect(mediaUploads.items).toHaveLength(0));
		expect(uploadMediaFile).toHaveBeenCalledTimes(2);
	});

	it('releases the preview when a batch finishes away from the library', async () => {
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		uploadMediaFile.mockResolvedValue({ id: 'away' });
		mediaUploads.add([photo('away.jpg')], target);
		const [tile] = mediaUploads.forScope(target.scopeKey);
		await vi.waitFor(() => expect(mediaUploads.items).toHaveLength(0));
		expect(revoke).toHaveBeenCalledWith(tile.previewURL);
	});

	it('refreshes the media list once for a multi-file upload batch', async () => {
		const resolvers: Array<(value: { id: string }) => void> = [];
		uploadMediaFile.mockImplementation(
			() =>
				new Promise<{ id: string }>((resolve) => {
					resolvers.push(resolve);
				})
		);

		const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
		const finished = vi.fn();
		const stopListening = mediaUploads.listen(target.scopeKey, finished);

		const files = Array.from(
			{ length: 4 },
			(_, index) => new File([`content-${index}`], `photo-${index + 1}.jpg`, { type: 'image/jpeg' })
		);
		mediaUploads.add(files, { scopeKey: 'actor-1\u0000ws-1', workspaceID: 'ws-1' });

		// Two uploads run in parallel; settle them one by one and confirm no refresh fires early.
		await vi.waitFor(() => expect(resolvers).toHaveLength(2));
		resolvers[0]({ id: 'media-1' });
		await vi.waitFor(() => expect(resolvers).toHaveLength(3));
		expect(invalidateSpy).not.toHaveBeenCalled();

		resolvers[1]({ id: 'media-2' });
		await vi.waitFor(() => expect(resolvers).toHaveLength(4));
		expect(invalidateSpy).not.toHaveBeenCalled();

		resolvers[2]({ id: 'media-3' });
		await Promise.resolve();
		expect(invalidateSpy).not.toHaveBeenCalled();

		resolvers[3]({ id: 'media-4' });
		await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());

		const mediaInvalidations = invalidateSpy.mock.calls.filter(
			([filters]) =>
				JSON.stringify(filters?.queryKey) === JSON.stringify(mediaQueryKeys.lists('ws-1'))
		);
		expect(mediaInvalidations).toHaveLength(1);
		expect(finished).toHaveBeenCalledWith(['media-1', 'media-2', 'media-3', 'media-4']);
		expect(mediaUploads.forScope('actor-1\u0000ws-1')).toHaveLength(0);

		stopListening();
		invalidateSpy.mockRestore();
	});
});
