import { describe, expect, test } from 'vitest';
import { collectDirectoryMediaFiles, isSupportedMediaFileName } from './pick-files';

function fakeFileHandle(name: string): FileSystemFileHandle {
	const handle: Partial<FileSystemFileHandle> = {
		kind: 'file',
		name,
		getFile: async () => new File(['x'], name)
	};
	// SAFETY: the folder reader only uses kind, name and getFile().
	return handle as FileSystemFileHandle;
}

function fakeDirectoryHandle(
	name: string,
	entries: Array<[string, FileSystemHandle]>
): FileSystemDirectoryHandle {
	const handle: Partial<FileSystemDirectoryHandle> = {
		kind: 'directory',
		name,
		entries: async function* () {
			for (const entry of entries) yield entry;
		}
	};
	// SAFETY: the folder reader only uses kind, name and entries().
	return handle as FileSystemDirectoryHandle;
}

describe('pick-files folder helpers', () => {
	test('recognizes supported media and caption extensions only', () => {
		expect(isSupportedMediaFileName('clip-01.MP4')).toBe(true);
		expect(isSupportedMediaFileName('photo.jpg')).toBe(true);
		expect(isSupportedMediaFileName('beat.mp3')).toBe(true);
		expect(isSupportedMediaFileName('captions.srt')).toBe(true);
		expect(isSupportedMediaFileName('notes.txt')).toBe(false);
		expect(isSupportedMediaFileName('.DS_Store')).toBe(false);
		expect(isSupportedMediaFileName('README')).toBe(false);
	});

	test('collects nested supported files in natural sorted order and skips hidden files', async () => {
		const sub = fakeDirectoryHandle('photos', [
			['photo-10.jpg', fakeFileHandle('photo-10.jpg')],
			['photo-2.jpg', fakeFileHandle('photo-2.jpg')],
			['notes.pdf', fakeFileHandle('notes.pdf')]
		]);
		const root = fakeDirectoryHandle('fitness-class', [
			['.hidden.mp4', fakeFileHandle('.hidden.mp4')],
			['clip-10.mp4', fakeFileHandle('clip-10.mp4')],
			['clip-2.mp4', fakeFileHandle('clip-2.mp4')],
			['photos', sub]
		]);

		const files = await collectDirectoryMediaFiles(root);
		expect(files.map((file) => file.name)).toEqual([
			'clip-2.mp4',
			'clip-10.mp4',
			'photo-2.jpg',
			'photo-10.jpg'
		]);
	});
});
