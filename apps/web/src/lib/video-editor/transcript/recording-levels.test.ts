import { afterEach, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../media/pool.svelte';
import {
	__setRecordingLevelsForTesting,
	loadRecordingLevels,
	recordingLevels
} from './recording-levels.svelte';

const files = new Map<string, Map<string, Blob>>();
const measure = vi.fn();
const source = {
	measure,
	read: async (_kind: string, key: string, name: string) => files.get(key)?.get(name) ?? null,
	write: async (_kind: string, key: string, name: string, blob: Blob) => {
		files.set(key, new Map(files.get(key)).set(name, blob));
	},
	remove: async (_kind: string, key: string) => {
		files.delete(key);
	}
};

const recording = (fileLastModified: number): MediaMetadata => ({
	id: 'talk',
	storageType: 'handle',
	fileName: 'talk.mp4',
	fileSize: 4_000,
	fileLastModified,
	mimeType: 'video/mp4',
	duration: 1,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'avc',
	hasAudio: true,
	bitrate: 0,
	tags: []
});

afterEach(() => {
	mediaPool.clear();
	files.clear();
});

it('measures a recording once, also across sessions, and again when its file changes', async () => {
	const levels = new Float32Array(100).fill(0.001).fill(0.1, 20, 60);
	measure.mockResolvedValue({ step: 0.01, levels });
	mediaPool.loadAll([recording(1)]);
	await loadRecordingLevels(['talk'], source);
	const first = recordingLevels('talk')!;
	expect(first.db[40]).toBeCloseTo(-20);
	await vi.waitFor(() => expect(files.size).toBe(1));

	// A new session starts without what the last one held in memory.
	__setRecordingLevelsForTesting('talk', null);
	await loadRecordingLevels(['talk'], source);
	expect(recordingLevels('talk')).toEqual(first);
	expect(measure).toHaveBeenCalledOnce();

	__setRecordingLevelsForTesting('talk', null);
	mediaPool.clear();
	mediaPool.loadAll([recording(2)]);
	await loadRecordingLevels(['talk'], source);
	expect(measure).toHaveBeenCalledTimes(2);
});
