/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Replies are JSON records of the MCP contract. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultTracks } from '#lib/video-editor/project/defaults.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { EditorAgentOperationError, type EditorAgentRequest } from './browser-relay';
import { withShortIDs } from './short-ids.svelte';
import { videoAgentRevision } from './video-revision.svelte';

const TITLE = '1a2b3c4d-0000-4000-8000-000000000001';
const TWIN = '1a2b3c4d-0000-4000-8000-000000000002';
const CLIP = '9f8e7d6c-0000-4000-8000-000000000003';
const MEDIA = '5e5e5e5e-0000-4000-8000-000000000004';

function clip(id: string): TimelineItem {
	return {
		id,
		type: 'video',
		trackId: 'track-video-main',
		mediaId: MEDIA,
		label: id,
		from: 0,
		durationInFrames: 30
	};
}

function show(...ids: string[]) {
	timelineStore.setAll({ fps: 30, tracks: createDefaultTracks(), items: ids.map(clip) });
}

function ask(args: Record<string, unknown>): EditorAgentRequest {
	return { id: 'request', operation: 'video_edit', status: 'running', arguments: args };
}

beforeEach(() => show(TITLE, CLIP));
afterEach(() => timelineStore.__resetForTesting());

it('answers with the start of each id and takes it back, also inside longer names', async () => {
	const handle = vi.fn(async (_request: EditorAgentRequest) => ({
		changed_ids: [TITLE],
		lines: [`${CLIP} V1 0-30`],
		candidates: { [`pause:${CLIP}:1.2`]: true },
		media_id: MEDIA
	}));
	const reply = await withShortIDs(
		ask({ itemId: '1a2b3c4d', candidateIds: ['pause:9f8e7d6c:1.2'], mediaId: MEDIA }),
		handle
	);
	expect(handle.mock.calls[0]![0].arguments).toEqual({
		itemId: TITLE,
		candidateIds: [`pause:${CLIP}:1.2`],
		mediaId: MEDIA
	});
	expect(reply).toEqual({
		changed_ids: ['1a2b3c4d'],
		lines: ['9f8e7d6c V1 0-30'],
		candidates: { 'pause:9f8e7d6c:1.2': true },
		media_id: MEDIA
	});
});

it('leaves colours, whole ids and unknown words alone', async () => {
	const args = { color: '#1a2b3c4d', itemId: CLIP, text: 'deadbeef 1a2b3c4d-notes' };
	const handle = vi.fn(async (_request: EditorAgentRequest) => ({}));
	await withShortIDs(ask(args), handle);
	expect(handle.mock.calls[0]![0].arguments).toEqual(args);
});

it('keeps whole ids where two start the same and refuses their short form', async () => {
	show(TITLE, TWIN, CLIP);
	expect(await withShortIDs(ask({}), async () => ({ ids: [TITLE, TWIN, CLIP] }))).toEqual({
		ids: [TITLE, TWIN, '9f8e7d6c']
	});
	await expect(withShortIDs(ask({ itemId: '1a2b3c4d' }), async () => ({}))).rejects.toThrow(
		/start of several ids/
	);
});

it('shortens the ids of removed clips and of clips named in an error', async () => {
	const removed = await withShortIDs(ask({}), async () => {
		show(CLIP);
		return { removed: [TITLE] };
	});
	expect(removed).toEqual({ removed: ['1a2b3c4d'] });
	await expect(
		withShortIDs(ask({}), async () => {
			throw new EditorAgentOperationError('locked', `${CLIP} is locked`);
		})
	).rejects.toThrow('9f8e7d6c is locked');
});

it('names revisions by twelve characters and still notices an old one', async () => {
	const revision = await videoAgentRevision();
	const handle = vi.fn(async (_request: EditorAgentRequest) => ({ revision }));
	const { revision: short } = await withShortIDs(ask({}), handle);
	expect(short).toBe(revision.slice(0, 12));
	await withShortIDs(ask({ expected_revision: short }), handle);
	expect(handle.mock.calls[1]![0].arguments.expected_revision).toBe(revision);
	show(CLIP);
	await withShortIDs(ask({ expected_revision: short }), handle);
	expect(handle.mock.calls[2]![0].arguments.expected_revision).toBe(short);
});
