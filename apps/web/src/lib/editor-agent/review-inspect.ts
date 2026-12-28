/*
 * What an agent reads about the review: the question it asked, the answer, and every open note
 * with its place, the layers it touches and the files behind them.
 */
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import {
	layersAt,
	reviewedSequence,
	reviewStore,
	type PlacedNote,
	type ReviewedSequence
} from '#lib/video-editor/review/review-store.svelte.ts';
import type {
	ReviewNote,
	ReviewNoteArea,
	ReviewRequest,
	ReviewStage
} from '#lib/video-editor/review/types.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';

const percent = (fraction: number) => Math.round(fraction * 1000) / 10;

function describeArea(area: ReviewNoteArea) {
	const { width, height } = area;
	return {
		x_percent: percent(area.x),
		y_percent: percent(area.y),
		...(width !== undefined && { width_percent: percent(width) }),
		...(height !== undefined && { height_percent: percent(height) })
	};
}

function describeLayer(item: TimelineItem) {
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	return {
		item_id: item.id,
		type: item.type,
		name: item.label,
		...(media && { media_id: media.id, file: media.sourcePath ?? media.fileName })
	};
}

function describeNote({ note, place }: PlacedNote, sequence: ReviewedSequence) {
	return {
		id: note.id,
		author: note.author,
		text: note.text,
		frame: place.frame,
		time_seconds: Math.round((place.frame / sequence.fps) * 100) / 100,
		...(!place.present && { moment: 'no longer in the video' }),
		...(note.area && { area: describeArea(note.area) }),
		// Top first. With an area these are the layers under it, so a graphic comes before the footage.
		layers: place.present
			? layersAt(place.frame, note.area, sequence).slice(0, 6).map(describeLayer)
			: [],
		...(note.replies.length > 0 && {
			replies: note.replies.map(({ author, text }) => ({ author, text }))
		}),
		done: note.doneAt !== undefined
	};
}

function latestRequest(sequenceId: string | null) {
	return reviewStore.data.requests
		.filter((request) => request.sequenceId === sequenceId)
		.toSorted((a, b) => b.requestedAt - a.requestedAt)[0];
}

function approvedStages(sequenceId: string | null) {
	return reviewStore.data.requests
		.filter((request) => request.sequenceId === sequenceId && request.answer === 'approved')
		.map((request) => request.stage);
}

/** The short form in `editor_context`, so an agent notices notes without asking. */
export function reviewSummary() {
	const sequenceId = sequenceStore.activeSequenceId;
	const request = latestRequest(sequenceId);
	return {
		open_notes: reviewStore.openNotes.length,
		request: request ? { stage: request.stage, answer: request.answer ?? 'waiting' } : null,
		approved: approvedStages(sequenceId)
	};
}

const AFTER_APPROVAL = {
	cut: 'The cut is approved. Next: make a still for each graphic and place it.',
	storyboard: 'The storyboard is approved. Next: animate the stills.',
	final: 'The video is approved. Next: export it with export_start.'
} satisfies Record<ReviewStage, string>;

/** What to do now, so an agent can follow the review without knowing it beforehand. */
function nextStep(request: ReviewRequest | undefined, open: readonly ReviewNote[]): string {
	if (request && request.answer === undefined)
		return 'They are still looking. Call review_inspect again with wait_seconds 50.';
	const yours = open.filter((note) => (note.replies.at(-1)?.author ?? note.author) === 'person');
	if (yours.length > 0)
		return 'Make each change, then answer its note with review.reply. When every note is answered, ask again with review.request.';
	if (request?.answer === 'changes')
		return 'They want changes but left no note. Ask them what to change.';
	if (request?.answer === 'approved') return AFTER_APPROVAL[request.stage];
	return 'Nothing to do. Use review.request when you want them to look.';
}

/** The review of the sequence an agent asked about, or of the open one. */
export function describeReview({ includeDone = false }: { includeDone?: boolean } = {}) {
	const awaited = reviewStore.awaited;
	const sequence =
		(awaited && reviewedSequence(awaited.sequenceId)) ??
		reviewedSequence(sequenceStore.activeSequenceId)!;
	const request = latestRequest(sequence.id);
	const placed = reviewStore.notesIn(sequence);
	const open = placed.filter(({ note }) => note.doneAt === undefined);
	const served = includeDone ? placed : open;
	reviewStore.readByAgent(
		served.map(({ note }) => note),
		request
	);
	const others = new Map<string, number>();
	for (const note of reviewStore.data.notes) {
		if (note.sequenceId === sequence.id || note.doneAt !== undefined) continue;
		const id = note.sequenceId ?? 'root';
		others.set(id, (others.get(id) ?? 0) + 1);
	}
	const step = nextStep(
		request,
		open.map(({ note }) => note)
	);
	return {
		sequence_id: sequence.id ?? 'root',
		// `waiting` keeps a held call open until the person answers.
		status: request && request.answer === undefined ? 'waiting' : 'ready',
		next_step:
			sequence.id === sequenceStore.activeSequenceId
				? step
				: `${step} They have another sequence open: run sequence.switch with sequenceId ${JSON.stringify(sequence.id)} before you edit.`,
		request: request
			? {
					stage: request.stage,
					message: request.message ?? null,
					answer: request.answer ?? 'waiting'
				}
			: null,
		approved: approvedStages(sequence.id),
		open_notes: open.length,
		notes: served.map((entry) => describeNote(entry, sequence)),
		...(others.size > 0 && {
			other_sequences: [...others].map(([sequence_id, open_notes]) => ({ sequence_id, open_notes }))
		})
	};
}
