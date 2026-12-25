import { afterEach, beforeEach, expect, it } from 'vitest';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import type { Project, TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { handleVideoAgentRequest } from '../video-executor.svelte';
import type { ChatEdit } from './types';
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
	importFiles: async () => []
});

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
