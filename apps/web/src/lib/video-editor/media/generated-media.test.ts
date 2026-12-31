import type { MediaMetadata } from '@openpost/editor-shared/media';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as uploads from '#lib/media-upload-client.ts';
import * as mediaQueries from '#lib/query/media.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { placeGeneratedMedia, saveProjectMedia, WORKSPACE_MEDIA_TAG } from './generated-media';
import * as blobs from './resolve-media-blob';

// SAFETY: these are the fields that saving and placing a file read.
const file = {
	id: 'copy',
	fileName: 'rain.mp4',
	mimeType: 'video/mp4',
	duration: 2,
	fps: 30,
	width: 1080,
	height: 1920,
	tags: ['video', `${WORKSPACE_MEDIA_TAG}original`]
} as MediaMetadata;

beforeEach(() => {
	timelineStore.__resetForTesting();
	sequenceStore.reset();
});
afterEach(() => void vi.restoreAllMocks());

it('sends the project copy once the original is in the trash', async () => {
	const known = vi.spyOn(mediaQueries, 'queryMediaMetadata');
	vi.spyOn(blobs, 'resolveMediaBlob').mockResolvedValue(new Blob(['rain']));
	// SAFETY: only the id of the upload is read.
	const uploaded = { id: 'again' } as uploads.MediaUploadResult;
	const upload = vi.spyOn(uploads, 'uploadMediaFile').mockResolvedValue(uploaded);
	known.mockResolvedValue({ media: [{ id: 'original', url: '/media/original' }] });
	expect(await saveProjectMedia('ws', file)).toBe('original');
	expect(upload).not.toHaveBeenCalled();
	known.mockResolvedValue({ media: [{ id: 'original', url: '' }] });
	expect(await saveProjectMedia('ws', file)).toBe('again');
	known.mockResolvedValue({ media: [] });
	expect(await saveProjectMedia('ws', file)).toBe('again');
});

it('places a file only on the timeline it was meant for', async () => {
	expect(await placeGeneratedMedia(['made'], async () => file)).toBe(timelineStore.items[0]?.id);
	expect(timelineStore.items).toHaveLength(1);
	const open = vi.spyOn(sequenceStore, 'activeSequenceId', 'get');
	const placed = placeGeneratedMedia(['made'], async () => {
		open.mockReturnValue('another');
		return file;
	});
	await expect(placed).rejects.toThrow('It is in Media');
	await expect(placeGeneratedMedia(['made'], async () => null)).rejects.toThrow('It is in Media');
	expect(timelineStore.items).toHaveLength(1);
});

it('places nothing until every file is there, so trying again adds none twice', async () => {
	const both = ['one', 'two'];
	const placed = placeGeneratedMedia(both, async (id) => (id === 'one' ? file : null));
	await expect(placed).rejects.toThrow('It is in Media');
	expect(timelineStore.items).toHaveLength(0);
	const first = await placeGeneratedMedia(both, async () => file);
	expect(timelineStore.items).toHaveLength(2);
	expect(timelineStore.items.map((item) => item.id)).toContain(first);
});
