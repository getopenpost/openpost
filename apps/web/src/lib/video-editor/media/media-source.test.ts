import { afterEach, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getMediaObjectUrl, revokeMediaObjectUrl } from './media-source';

function record(getFile: () => Promise<File>): MediaMetadata {
	return {
		id: 'clip',
		storageType: 'handle',
		// SAFETY: resolving a linked source only calls getFile.
		fileHandle: { getFile } as FileSystemFileHandle,
		fileName: 'clip.mp4',
		fileSize: 4,
		mimeType: 'video/mp4',
		duration: 30,
		width: 0,
		height: 0,
		fps: 0,
		codec: '',
		bitrate: 0,
		tags: []
	};
}

afterEach(() => revokeMediaObjectUrl('clip'));

it('opens a finished import that was asked for while its placeholder was still failing', async () => {
	const placeholderRead = Promise.withResolvers<File>();
	const placeholder = record(() => placeholderRead.promise);
	const finished = record(async () => new File(['clip'], 'clip.mp4'));

	const requests = Promise.allSettled([
		getMediaObjectUrl(placeholder),
		getMediaObjectUrl(finished),
		getMediaObjectUrl(finished)
	]);
	placeholderRead.reject(new Error('The import has no file yet'));

	const [early, first, second] = await requests;
	expect(early.status).toBe('rejected');
	if (first.status !== 'fulfilled') throw first.reason;
	expect(await (await fetch(first.value)).text()).toBe('clip');
	expect(second).toEqual(first);
});

it('does not reopen a source that was removed while it was loading', async () => {
	const read = Promise.withResolvers<File>();
	const reopen = vi.fn<() => Promise<File>>(async () => new File(['clip'], 'clip.mp4'));
	const requests = Promise.allSettled([
		getMediaObjectUrl(record(() => read.promise)),
		getMediaObjectUrl(record(reopen))
	]);
	revokeMediaObjectUrl('clip');
	read.resolve(new File(['clip'], 'clip.mp4'));

	expect((await requests).map((request) => request.status)).toEqual(['rejected', 'rejected']);
	expect(reopen).not.toHaveBeenCalled();
});
