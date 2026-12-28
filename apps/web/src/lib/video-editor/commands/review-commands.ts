/*
 * Notes and approvals for agents, and the commands that open the Notes panel. They write the
 * review of the project, never the timeline, so they add nothing to undo.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { MAX_NOTE_LENGTH, reviewStore } from '../review/review-store.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandFailure, defineEditorCommand } from './types';

const noteText = z.string().trim().min(1).max(MAX_NOTE_LENGTH);
const fraction = z.number().min(0).max(1);

function noteMissing(noteId: string) {
	return commandFailure('missing', `Note ${noteId} does not exist in the open project`);
}

const replyCommand = defineEditorCommand({
	id: 'review.reply',
	label: m.engagement_reply,
	scope: 'global',
	palette: false,
	description:
		'Answer review note noteId in one or two sentences and, with done true (the default), mark it done. Use done false to ask something back. Read notes with review_inspect. Does not edit the video.',
	keywords: ['note', 'comment', 'feedback', 'resolve', 'done'],
	args: z.object({
		noteId: z.string().min(1).describe('Note id from review_inspect'),
		text: noteText.describe('What you changed, or your question'),
		done: z.boolean().default(true).describe('Mark the note done')
	}),
	run: (_ctx, args) => {
		const changed = args.done ? reviewStore.changedSinceRead(args.noteId) : null;
		if (changed) {
			reviewStore.readByAgent([changed]);
			const words = [changed, ...changed.replies.filter((reply) => reply.author === 'person')];
			return commandFailure(
				'conflict',
				`They changed note ${args.noteId} after you read it. It now says: ${words
					.map(({ text }) => JSON.stringify(text))
					.join(', then ')}. Make that change, then answer again.`
			);
		}
		if (!reviewStore.reply(args.noteId, 'agent', args.text)) return noteMissing(args.noteId);
		if (args.done) reviewStore.setDone(args.noteId, true);
		return { ok: true as const, noteId: args.noteId, done: args.done };
	}
});

const addNoteCommand = defineEditorCommand({
	id: 'review.addNote',
	label: m.people_note_add,
	scope: 'global',
	palette: false,
	description:
		'Leave a note for the person at a frame (default the playhead), such as a question or a choice they should make. area marks part of the picture in fractions of its size. Does not edit the video.',
	keywords: ['note', 'comment', 'question', 'ask', 'feedback'],
	args: z.object({
		text: noteText,
		frame: z.number().int().nonnegative().optional().describe('Sequence frame'),
		itemId: z.string().min(1).optional().describe('Clip the note is about'),
		area: z
			.object({
				x: fraction.describe('Left edge, 0 to 1'),
				y: fraction.describe('Top edge, 0 to 1'),
				width: fraction.optional(),
				height: fraction.optional()
			})
			.optional()
	}),
	run: (_ctx, args) => {
		if (args.itemId && !timelineStore.itemById.has(args.itemId))
			return commandFailure('missing', `Timeline item ${args.itemId} does not exist`);
		const last = Math.max(0, sequenceStore.activeDurationInFrames - 1);
		const note = reviewStore.addNote({
			text: args.text,
			author: 'agent',
			frame: Math.min(args.frame ?? timelineStore.currentFrame, last),
			area: args.area,
			itemId: args.itemId
		});
		return { ok: true as const, noteId: note.id, frame: note.frame };
	}
});

const requestCommand = defineEditorCommand({
	id: 'review.request',
	label: m.video_editor_review_ask,
	scope: 'global',
	palette: false,
	description:
		'Ask the person to approve a stage before you go on: cut, storyboard (stills of the planned graphics in place) or final. message says what to look at. Then call review_inspect with wait_seconds for the answer.',
	keywords: ['approval', 'approve', 'review', 'storyboard', 'sign off', 'feedback'],
	args: z.object({
		stage: z.enum(['cut', 'storyboard', 'final']),
		message: z.string().trim().min(1).max(500).optional().describe('One or two plain sentences')
	}),
	run: (_ctx, args) => {
		if (timelineStore.items.length === 0)
			return commandFailure('empty', 'The open sequence has nothing to review yet');
		reviewStore.request(args.stage, args.message);
		return {
			ok: true as const,
			stage: args.stage,
			next_step: 'Call review_inspect with wait_seconds 50, again and again, until they answer.'
		};
	}
});

export const reviewCommands = [replyCommand, addNoteCommand, requestCommand];
