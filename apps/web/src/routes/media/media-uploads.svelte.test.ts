import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaQueryKeys } from '@openpost/query-catalog';

const uploadMediaFile = vi.fn();

// The queue is what this checks; a real upload needs a server and storage.
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('#lib/media-upload-client.ts', () => ({
	uploadMediaFile: (...args: unknown[]) => uploadMediaFile(...args)
}));

import { queryClient } from '#lib/query/client.ts';
import { mediaUploads } from './media-uploads.svelte.ts';

afterEach(() => {
	uploadMediaFile.mockReset();
	queryClient.clear();
});

describe('mediaUploads batch reconciliation', () => {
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
		const stopListening = mediaUploads.listen(finished);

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
