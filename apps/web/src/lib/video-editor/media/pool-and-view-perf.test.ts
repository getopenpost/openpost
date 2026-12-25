import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from './pool.svelte';
import { editorSession } from '../editor.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import * as sequenceViewStorage from '../sequences/sequence-view-storage';

function makeMedia(id: string): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: `${id}.mp4`,
		fileSize: 1024,
		mimeType: 'video/mp4',
		duration: 120,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc1',
		bitrate: 1_000_000,
		tags: ['video'],
		keyframeTimestamps: Array.from({ length: 1000 }, (_, i) => i * 2)
	};
}

afterEach(() => {
	mediaPool.clear();
	editorSession.stopAutosaveTimers();
	// Test files share this session, so the next one must not find an open project here.
	Reflect.deleteProperty(editorSession, 'projectId');
	timelineStore.__resetForTesting();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('mediaPool raw storage and memoized list', () => {
	it('keeps raw MediaMetadata references without deep proxying and memoizes mediaList', () => {
		const m1 = makeMedia('m1');
		const m2 = makeMedia('m2');
		mediaPool.loadAll([m1, m2]);

		// Raw object & array identity preserved (no deep Svelte Proxy)
		expect(mediaPool.get('m1')).toBe(m1);
		expect(mediaPool.get('m1')?.keyframeTimestamps).toBe(m1.keyframeTimestamps);

		// Memoized mediaList returns identical array across repeated reads
		const firstList = mediaPool.mediaList;
		const secondList = mediaPool.mediaList;
		expect(firstList).toBe(secondList);
		expect(firstList).toEqual([m1, m2]);

		// Status update updates entry without mutating raw media object
		mediaPool.setStatus('m1', 'failed', 'disk error');
		expect(mediaPool.entry('m1')?.status).toBe('failed');
		expect(mediaPool.entry('m1')?.error).toBe('disk error');
		expect(mediaPool.get('m1')).toBe(m1);
	});
});

describe('sequence view persistence debouncing', () => {
	it('coalesces rapid scroll and zoom view writes and flushes on demand', () => {
		vi.useFakeTimers();
		const writeSpy = vi
			.spyOn(sequenceViewStorage, 'writeSequenceView')
			.mockImplementation(() => undefined);

		// Configure a loaded project state without touching disk
		Object.defineProperty(editorSession, 'projectId', {
			value: 'proj-debounce',
			configurable: true,
			writable: true
		});
		editorSession.loading = false;
		editorSession.loadError = '';

		for (let i = 0; i < 40; i++) {
			timelineStore._setScrollPosition(i * 25);
			timelineStore._setZoomLevel(0.5 + i * 0.02);
			editorSession.rememberActiveSequence(null, 'media');
		}

		// No synchronous storage writes during rapid interaction
		expect(writeSpy).toHaveBeenCalledTimes(0);

		vi.advanceTimersByTime(300);
		expect(writeSpy).toHaveBeenCalledTimes(1);
		expect(writeSpy.mock.calls[0]?.[2]).toMatchObject({
			scrollPosition: 39 * 25,
			zoomLevel: 0.5 + 39 * 0.02,
			leftPanel: 'media'
		});

		// Pending write flushes immediately when leaving or stopping timers
		timelineStore._setScrollPosition(1234);
		editorSession.rememberActiveSequence(null, 'media');
		expect(writeSpy).toHaveBeenCalledTimes(1);
		editorSession.flushSequenceView();
		expect(writeSpy).toHaveBeenCalledTimes(2);
		expect(writeSpy.mock.calls[1]?.[2]?.scrollPosition).toBe(1234);
	});
});
