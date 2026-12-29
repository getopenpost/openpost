import { afterEach, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { filmstripCache } from '../media/filmstrip-client';
import { mediaPool } from '../media/pool.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { TimelineMediaTiles } from './timeline-media-tiles.svelte';

const media: MediaMetadata = {
	id: 'clip-media',
	storageType: 'cloud',
	remoteUrl: 'https://media.example/clip.mp4',
	fileName: 'clip.mp4',
	fileSize: 1000,
	mimeType: 'video/mp4',
	duration: 10,
	width: 640,
	height: 360,
	fps: 30,
	codec: 'avc',
	bitrate: 1000,
	hasAudio: false,
	tags: ['video']
};

afterEach(() => {
	vi.restoreAllMocks();
	mediaPool.clear();
	timelineStore.__resetForTesting();
});

it('asks for the frames of a clip again after its file is replaced and after a failure', async () => {
	mediaPool.loadAll([media]);
	timelineStore._setItems([
		{
			id: 'clip',
			type: 'video',
			label: 'Clip',
			trackId: 'track',
			from: 0,
			durationInFrames: 300,
			mediaId: media.id
		}
	]);
	const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
	const request = vi
		.spyOn(filmstripCache, 'getFilmstrip')
		.mockRejectedValue(new Error('The file could not be read.'));
	const tiles = new TimelineMediaTiles({
		viewport: () => ({ scrollLeft: 0, width: 800 }),
		pxPerFrame: () => 2,
		fps: () => 30,
		visibleItemIds: () => new Set(['clip']),
		frameToPx: (frame) => frame * 2,
		headerWidth: 0
	});

	tiles.syncFilmstrips();
	await Promise.resolve();
	tiles.syncFilmstrips();
	expect(request).toHaveBeenCalledTimes(1);

	now.mockReturnValue(4000);
	tiles.syncFilmstrips();
	await Promise.resolve();
	expect(request).toHaveBeenCalledTimes(2);

	mediaPool.loadAll([{ ...media, remoteUrl: 'https://media.example/replaced.mp4' }]);
	tiles.syncFilmstrips();
	expect(request).toHaveBeenCalledTimes(3);
	expect(request.mock.lastCall?.[0].remoteUrl).toBe('https://media.example/replaced.mp4');
});

it('ignores a failed thumbnail request after relinking to a working file', async () => {
	mediaPool.loadAll([media]);
	timelineStore._setItems([
		{
			id: 'relink',
			type: 'video',
			label: 'Clip',
			trackId: 'track',
			from: 0,
			durationInFrames: 300,
			mediaId: media.id
		}
	]);
	const old = Promise.withResolvers<never>();
	vi.spyOn(filmstripCache, 'getFilmstrip')
		.mockReturnValueOnce(old.promise)
		.mockResolvedValue({ frames: [], isComplete: true, isExtracting: false, progress: 1 });
	const tiles = new TimelineMediaTiles({
		viewport: () => ({ scrollLeft: 0, width: 800 }),
		pxPerFrame: () => 2,
		fps: () => 30,
		visibleItemIds: () => new Set(['relink']),
		frameToPx: (frame) => frame * 2,
		headerWidth: 0
	});
	try {
		tiles.syncFilmstrips();
		mediaPool.loadAll([{ ...media, remoteUrl: 'https://media.example/new.mp4' }]);
		tiles.syncFilmstrips();
		old.reject(new Error('Old file missing'));
		await Promise.resolve();
		expect(tiles.filmstrips[media.id].failed).toBe(false);
	} finally {
		tiles.dispose();
	}
});

it('terminates a failed thumbnail worker and lets the next preview try again', () => {
	const workers: EventTarget[] = [];
	const terminate = vi.fn();
	class WorkerStub extends EventTarget {
		constructor() {
			super();
			workers.push(this);
		}
		postMessage() {}
		terminate = terminate;
	}
	vi.stubGlobal('Worker', WorkerStub);
	filmstripCache.clearAll();
	try {
		filmstripCache.prewarm();
		workers[0].dispatchEvent(new Event('error'));
		expect(terminate).toHaveBeenCalledOnce();
		filmstripCache.prewarm();
		expect(workers).toHaveLength(2);
	} finally {
		filmstripCache.clearAll();
	}
});
