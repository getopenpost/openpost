import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import * as generatedMedia from '#lib/video-editor/media/generated-media.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import type { Project, TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { handleVideoAgentRequest } from '../video-executor.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ChatDestination, ChatEdit } from './types';
import { createVideoChatEditor } from './video-chat-editor.svelte';

const track: TimelineTrack = {
	id: 'v1',
	name: 'V1',
	kind: 'video',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false
};

function clip(id: string, from: number, extra: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id,
		trackId: track.id,
		type: 'text',
		label: id,
		text: `Words of ${id}`,
		from,
		durationInFrames: 60,
		transform: { x: 0, y: 0, width: 800, height: 200, rotation: 0, opacity: 1 },
		...extra
	};
}

const editor = createVideoChatEditor({
	projectID: 'project',
	handle: (request) => handleVideoAgentRequest(request),
	workspaceID: 'ws',
	importFiles: async () => [],
	importMedia: async () => null
});

const open = new AbortController().signal;

let unregister: () => void = () => {};
afterEach(() => unregister());

beforeEach(() => {
	unregister = editorCommands.register([...timelineCommands]);
	commandHistory.clearHistory();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
	editorSession.project = {
		id: 'project',
		name: 'Launch',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 4,
		metadata: { width: 1080, height: 1920, fps: 30, backgroundColor: '#000000' },
		timeline: { tracks: [track], items: [] }
	} satisfies Project;
	editorSession.loading = false;
	timelineStore.setAll({
		tracks: [track],
		items: [clip('title', 0), clip('outro', 60)],
		currentFrame: 45,
		fps: 30
	});
	editorSelection.selectItem('title');
});

async function setText(text: string): Promise<ChatEdit> {
	const id = crypto.randomUUID();
	const result = await editor.run({
		id,
		operation: 'video_edit',
		arguments: { actions: [{ kind: 'text.set', target_id: 'title', value: { text } }] }
	});
	return {
		requestID: id,
		before: String(result.before_revision),
		after: String(result.after_revision)
	};
}

const words = () => timelineStore.itemById.get('title')?.text;

it('tells the model what is open, where the playhead is and what "this" means', async () => {
	expect(editor.selection()).toMatchObject({ label: 'Words of title', kind: 'text' });
	const facts = await editor.facts(true);
	expect(facts).toContain('"Launch" 1080x1920, 30 fps, 120 frames (0:04)');
	expect(facts).toContain('Playhead: frame 45 (0:01)');
	expect(facts).toContain('Selected: Words of title (title)');
	expect(facts).toMatch(/^.*outro.*Words of outro.*$/m);
	expect(await editor.facts(false)).toContain('Nothing is selected');
});

it('takes back all edits of a request, and only once', async () => {
	const edits = [await setText('First'), await setText('Second')];
	expect(words()).toBe('Second');
	expect(await editor.standing(edits)).toBe('applied');
	expect(await editor.undo(edits)).toBe('undone');
	expect(words()).toBe('Words of title');
	expect(await editor.standing(edits)).toBe('undone');
	expect(await editor.undo(edits)).toBe('already');
});

it('never undoes what the person did after the request', async () => {
	const edits = [await setText('From the assistant')];
	await editorCommands.invoke('clip.delete', { itemIds: ['outro'] });
	expect(timelineStore.itemById.has('outro')).toBe(false);
	expect(await editor.undo(edits)).toBe('changed');
	expect(words()).toBe('From the assistant');
	commandHistory.undo();
	expect(await editor.undo(edits)).toBe('undone');
	expect(words()).toBe('Words of title');
	expect(timelineStore.itemById.has('outro')).toBe(true);
});

it('puts a finished clip after the one it follows, wherever that is by then', async () => {
	const imported = { id: 'made', fileName: 'made.mp4' };
	const adding = createVideoChatEditor({
		projectID: 'project',
		workspaceID: 'ws',
		handle: (request) => handleVideoAgentRequest(request),
		importFiles: async () => [],
		// SAFETY: only the id of the imported file is read here.
		importMedia: async () => imported as MediaMetadata
	});
	const start = async (destination: ChatDestination) => {
		const request = await adding.add(['media'], destination, open);
		return JSON.stringify(request.arguments);
	};
	const after = adding.destination({ after_item: 'title' });
	expect(after.frame).toBe(60);
	expect(adding.destination({}).frame).toBe(45);
	expect(() => adding.destination({ after_item: 'nowhere' })).toThrow('nowhere');
	timelineStore.setAll({
		tracks: [track],
		items: [clip('title', 30), clip('outro', 90)],
		currentFrame: 0,
		fps: 30
	});
	expect(await start(after)).toContain('{"media":"made","at":{"frames":90}}');
	timelineStore.setAll({ tracks: [track], items: [], currentFrame: 0, fps: 30 });
	expect(await start(after)).toContain('"at":{"frames":60}');
	await expect(start({ ...after, sequence: 'another' })).rejects.toThrow('Another sequence');
	await expect(editor.add(['media'], after, open)).rejects.toThrow('Another project');
});

it('imports no more files once it is cancelled', async () => {
	const cancel = new AbortController();
	const importMedia = vi.fn(async (id: string) => {
		cancel.abort();
		// SAFETY: only the id of the imported file is read here.
		return { id } as MediaMetadata;
	});
	const adding = createVideoChatEditor({
		projectID: 'project',
		workspaceID: 'ws',
		handle: (request) => handleVideoAgentRequest(request),
		importFiles: async () => [],
		importMedia
	});
	const added = adding.add(['one', 'two'], adding.destination({}), cancel.signal);
	await expect(added).rejects.toThrow();
	expect(importMedia.mock.calls).toEqual([['one', cancel.signal]]);
});

it('counts a removed recording as a loss, but not a first video next to it', () => {
	const sound = clip('sound', 0, { type: 'audio', durationInFrames: 3600 });
	const video = clip('made', 0, { type: 'video', durationInFrames: 150 });
	const show = (items: TimelineItem[]) =>
		timelineStore.setAll({ tracks: [track], items, currentFrame: 0, fps: 30 });
	show([sound]);
	const loss = editor.measure();
	show([sound, video]);
	expect(loss()).toBeNull();
	show([video]);
	expect(loss()).toEqual({ kind: 'time', removedSeconds: 120, totalSeconds: 120 });
});

it('leaves another sequence alone when it opens during the import', async () => {
	const importing = Promise.withResolvers<MediaMetadata>();
	const adding = createVideoChatEditor({
		projectID: 'project',
		workspaceID: 'ws',
		handle: (request) => handleVideoAgentRequest(request),
		importFiles: async () => [],
		importMedia: () => importing.promise
	});
	const added = adding.add(['media'], adding.destination({}), open);
	const another = vi.spyOn(sequenceStore, 'activeSequenceId', 'get').mockReturnValue('another');
	// SAFETY: only the id of the imported file is read here.
	importing.resolve({ id: 'made' } as MediaMetadata);
	await expect(added).rejects.toThrow('Another sequence');
	another.mockRestore();
});

it('sends a linked file again after it was saved again or left Media', async () => {
	const known = vi.spyOn(generatedMedia, 'inMedia').mockResolvedValue(true);
	const file = (fileLastModified: number) =>
		// SAFETY: these are the only fields the Assistant reads.
		({
			id: 'linked',
			fileName: 'cut.mp4',
			fileSize: 10,
			fileLastModified,
			duration: 2
		}) as MediaMetadata;
	const upload = vi
		.spyOn(generatedMedia, 'saveProjectMedia')
		.mockImplementation(async (_workspace, media) => `upload-${media.fileLastModified}`);
	mediaPool.upsert(file(1), 'ready');
	expect(await editor.source('linked', {})).toBe('upload-1');
	expect(await editor.source('linked', {})).toBe('upload-1');
	mediaPool.upsert(file(2), 'ready');
	expect(await editor.source('linked', {})).toBe('upload-2');
	expect(upload).toHaveBeenCalledTimes(2);
	known.mockResolvedValue(false);
	expect(await editor.source('linked', {})).toBe('upload-2');
	expect(upload).toHaveBeenCalledTimes(3);
	known.mockRestore();
	upload.mockRestore();
	mediaPool.remove('linked');
});

it('sends only files it can name', async () => {
	const media = '0f2d6c1e-1111-4222-8333-444455556666';
	expect(await editor.source(media, {})).toBe(media);
	await expect(editor.source('title', {})).rejects.toThrow('has no file');
	await expect(editor.source('holiday.mp4', {})).rejects.toThrow('holiday.mp4');
});
