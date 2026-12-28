/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Agent replies are JSON records; the tests read the fields the MCP contract names. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { contentCommands } from '#lib/video-editor/commands/content-commands.ts';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { reviewCommands } from '#lib/video-editor/commands/review-commands.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { reviewStore } from '#lib/video-editor/review/review-store.svelte.ts';
import { createSequence, switchSequence } from '#lib/video-editor/sequences/sequence-actions.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { handleVideoAgentRequest } from './video-executor.svelte';
import { videoAgentRevision } from './video-revision.svelte';

let unregister = () => {};

function request(operation: string, args: Record<string, unknown> = {}) {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation,
		status: 'running',
		arguments: { project_id: editorSession.project!.id, ...args }
	});
}

async function edit(actions: Record<string, unknown>[]) {
	return request('video_edit', { actions, expected_revision: await videoAgentRevision() });
}

beforeEach(() => {
	unregister = editorCommands.register([...contentCommands, ...reviewCommands]);
	const project = createBlankProject('Launch');
	editorSession.project = project;
	editorSession.loading = false;
	const [v1, v2] = ['V1', 'V2'].map((id, index) => ({
		...project.timeline!.tracks[0]!,
		id,
		name: id,
		kind: 'video' as const,
		order: 1 - index
	}));
	const box = { x: 0, y: 0, width: 1920, height: 1080, rotation: 0, opacity: 1 };
	const items: TimelineItem[] = [
		{
			id: 'webcam',
			trackId: 'V1',
			type: 'image',
			label: 'Webcam',
			from: 0,
			durationInFrames: 300,
			transform: box
		},
		{
			id: 'title',
			trackId: 'V2',
			type: 'text',
			label: 'Title',
			text: 'Hello',
			from: 0,
			durationInFrames: 300,
			// The upper left quarter: 960 px left and 540 px up from the middle of the picture.
			transform: { ...box, x: -480, y: -270, width: 960, height: 540 }
		}
	];
	timelineStore.setAll({ tracks: [v2!, v1!], items, currentFrame: 0, fps: 30 });
});

afterEach(() => {
	unregister();
	editorSession.stopAutosaveTimers();
	reviewStore.reset();
	editorSession.project = null;
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
});

it('gives an agent each note with its time, place and layers, and takes its answer', async () => {
	reviewStore.addNote({
		text: 'Bigger',
		author: 'person',
		frame: 45,
		area: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }
	});
	reviewStore.addNote({ text: 'Not over my face', author: 'person', frame: 90 });

	const context = await request('editor_context');
	expect(context.review).toMatchObject({ open_notes: 2, request: null });

	const read = await request('review_inspect');
	expect(read).toMatchObject({
		status: 'ready',
		next_step: expect.stringContaining('review.reply'),
		open_notes: 2,
		notes: [
			{
				text: 'Bigger',
				time_seconds: 1.5,
				area: { x_percent: 10, y_percent: 10, width_percent: 20, height_percent: 10 },
				layers: [{ item_id: 'title' }, { item_id: 'webcam' }]
			},
			{ text: 'Not over my face', time_seconds: 3 }
		]
	});

	// SAFETY: the match above proved the reply lists the two notes; each carries its id.
	const [first] = read.notes as { id: string }[];
	const undoSteps = commandHistory.undoStack.length;
	const receipt = await edit([
		{ kind: 'review.reply', args: { noteId: first!.id, text: 'Made it 20% bigger.' } }
	]);
	// An answer is stored work, but it is not an edit of the video.
	expect(receipt).toMatchObject({ status: 'committed' });
	expect(receipt.after_revision).toBe(receipt.before_revision);
	expect(commandHistory.undoStack).toHaveLength(undoSteps);
	expect(await request('review_inspect')).toMatchObject({
		open_notes: 1,
		notes: [{ text: 'Not over my face' }]
	});
	expect(await request('review_inspect', { include_done: true })).toMatchObject({
		notes: [
			{ done: true, replies: [{ author: 'agent', text: 'Made it 20% bigger.' }] },
			{ done: false }
		]
	});
});

it('takes the answers back when another action of the batch fails', async () => {
	const note = reviewStore.addNote({ text: 'Shorter', author: 'person', frame: 0 });
	await expect(
		edit([
			{ kind: 'review.reply', args: { noteId: note.id, text: 'Done.' } },
			{ kind: 'text.set', args: { itemId: 'gone', text: 'Hi' } }
		])
	).rejects.toThrow(/gone/);
	expect(reviewStore.openNotes.map((entry) => entry.note)).toEqual([note]);
});

it('opens a done note again when the person answers it', () => {
	const note = reviewStore.addNote({ text: 'Shorter', author: 'person', frame: 0 });
	reviewStore.reply(note.id, 'agent', 'Cut two seconds.');
	reviewStore.setDone(note.id, true);
	reviewStore.reply(note.id, 'person', 'Still too long.');
	expect(reviewStore.openNotes.map((entry) => entry.note.id)).toEqual([note.id]);
});

it('does not let an agent close a note the person changed after it was read', async () => {
	const note = reviewStore.addNote({ text: 'Shorter', author: 'person', frame: 0 });
	await request('review_inspect');
	reviewStore.setText(note.id, 'Longer, actually');
	const done = { kind: 'review.reply', args: { noteId: note.id, text: 'Cut two seconds.' } };
	await expect(edit([done])).rejects.toThrow(/Longer, actually/);
	expect(reviewStore.openNotes).toHaveLength(1);

	// The answer carried the new words, so the agent can go on from there.
	reviewStore.reply(note.id, 'person', 'By three seconds.');
	await expect(edit([done])).rejects.toThrow(/By three seconds/);
	await edit([done]);
	expect(reviewStore.openNotes).toHaveLength(0);
});

it('waits for its own question, even when the person looks at another sequence', async () => {
	const other = createSequence('Hook B');
	switchSequence(other);
	const second = reviewStore.request('final');
	switchSequence(null);
	await edit([{ kind: 'review.request', args: { stage: 'cut' } }]);
	const asked = reviewStore.openRequest!;
	let settled = false;
	const waiting = request('review_inspect', { wait_ms: 30_000 }).finally(() => (settled = true));
	await new Promise((resolve) => setTimeout(resolve, 0));
	switchSequence(other);
	reviewStore.answer(second.id, 'approved');
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(settled).toBe(false);

	reviewStore.answer(asked.id, 'changes');
	const answered = await waiting;
	expect(answered).toMatchObject({
		sequence_id: 'root',
		request: { stage: 'cut', answer: 'changes' },
		approved: [],
		next_step: expect.stringContaining('sequence.switch')
	});
	expect(answered.revision).toBe(await videoAgentRevision());
});

it('holds an approval request open until the person answers', async () => {
	await edit([{ kind: 'review.request', args: { stage: 'storyboard', message: 'Six stills.' } }]);
	expect(await request('review_inspect')).toMatchObject({
		status: 'waiting',
		next_step: expect.stringContaining('wait_seconds'),
		request: { stage: 'storyboard', message: 'Six stills.', answer: 'waiting' }
	});

	const waiting = request('review_inspect', { wait_ms: 30_000 });
	await Promise.resolve();
	reviewStore.answer(reviewStore.openRequest!.id, 'approved');
	expect(await waiting).toMatchObject({
		status: 'ready',
		request: { answer: 'approved' },
		approved: ['storyboard'],
		next_step: expect.stringContaining('animate')
	});
});

it('keeps notes with their own sequence', async () => {
	reviewStore.addNote({ text: 'Main', author: 'person', frame: 0 });
	switchSequence(createSequence('Hook B'));
	expect(await request('review_inspect')).toMatchObject({
		open_notes: 0,
		other_sequences: [{ sequence_id: 'root', open_notes: 1 }]
	});
});
