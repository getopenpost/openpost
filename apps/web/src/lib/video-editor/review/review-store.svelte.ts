/*
 * Notes and approvals of the open project. They are saved with it but are not edits: nothing here
 * touches undo or the authored revision.
 */
import { editorSession } from '../editor.svelte';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { resolveAnimatedItemAt, resolvedTransformForItem } from '../timeline/animated-properties';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import {
	anchorTo,
	footageAt,
	layersUnderArea,
	pictureLayersAt,
	placeOfNote,
	type NotePlace
} from './notes';
import type {
	ProjectReview,
	ReviewAuthor,
	ReviewNote,
	ReviewNoteArea,
	ReviewRequest,
	ReviewStage
} from './types';

export const MAX_NOTE_LENGTH = 2000;

const EMPTY: ProjectReview = { notes: [], requests: [] };

export interface PlacedNote {
	note: ReviewNote;
	place: NotePlace;
}

/** What places notes in a sequence, open or not. */
export interface ReviewedSequence {
	/** Null for the main sequence. */
	id: string | null;
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	fps: number;
	width: number;
	height: number;
}

function openSequence(): ReviewedSequence {
	return {
		id: sequenceStore.activeSequenceId,
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: timelineStore.fps,
		width: sequenceStore.activeWidth,
		height: sequenceStore.activeHeight
	};
}

/** The sequence with this id as it is now, or null when it is gone. */
export function reviewedSequence(id: string | null): ReviewedSequence | null {
	if (id === sequenceStore.activeSequenceId) return openSequence();
	if (id !== null) return sequenceStore.compositionById.get(id) ?? null;
	const { rootTimeline, rootResolution } = sequenceStore.snapshotRegistry();
	return { id, items: rootTimeline.items, tracks: rootTimeline.tracks, ...rootResolution };
}

/** Layers under an area of the picture at a frame, top first. */
export function layersAt(
	frame: number,
	area?: ReviewNoteArea,
	sequence = openSequence()
): TimelineItem[] {
	const { width, height } = sequence;
	return layersUnderArea(
		pictureLayersAt(sequence.items, sequence.tracks, frame),
		area,
		{ width, height },
		(item) => resolvedTransformForItem(resolveAnimatedItemAt(item, frame), width, height)
	);
}

/** What an agent has to know before it answers a note: the person's own words and mark. */
function askedInNote(note: ReviewNote): string {
	return JSON.stringify([
		note.text,
		note.area ?? null,
		note.replies.filter((reply) => reply.author === 'person').map((reply) => reply.text)
	]);
}

class ReviewStore {
	/** The person is choosing a spot or an area on the picture. */
	drawing = $state(false);
	/** The area of the note being written. */
	draftArea = $state.raw<ReviewNoteArea | null>(null);
	draftText = $state('');
	draftFrame = $state<number | null>(null);
	focusComposer = $state(false);
	selectedId = $state<string | null>(null);
	#waiting = new Set<() => void>();
	/** What each note said when an agent last read it. */
	#readByAgent = new Map<string, string>();
	/** The last question asked, until the agent has read the answer. */
	#askedId: string | null = null;

	get data(): ProjectReview {
		return editorSession.project?.review ?? EMPTY;
	}

	readonly #sequenceId = $derived(sequenceStore.activeSequenceId);

	/** Notes of the open sequence, in the order they play. */
	readonly notes = $derived.by((): PlacedNote[] =>
		this.notesIn({
			id: this.#sequenceId,
			items: timelineStore.items,
			fps: timelineStore.fps
		})
	);
	readonly openNotes = $derived(this.notes.filter(({ note }) => note.doneAt === undefined));
	readonly doneNotes = $derived(this.notes.filter(({ note }) => note.doneAt !== undefined));

	/** The question that waits for an answer in the open sequence. */
	readonly openRequest = $derived(
		this.data.requests.findLast(
			(request) => request.sequenceId === this.#sequenceId && request.answer === undefined
		) ?? null
	);

	notesIn({ id, items, fps }: Pick<ReviewedSequence, 'id' | 'items' | 'fps'>): PlacedNote[] {
		return this.data.notes
			.filter((note) => note.sequenceId === id)
			.map((note) => ({ note, place: placeOfNote(note, items, fps) }))
			.sort((a, b) => a.place.frame - b.place.frame || a.note.createdAt - b.note.createdAt);
	}

	/**
	 * The question an agent is waiting on. The person can open another sequence meanwhile, so it
	 * stays the last one asked until its answer was read.
	 */
	get awaited(): ReviewRequest | null {
		const { requests } = this.data;
		return (
			requests.find((request) => request.id === this.#askedId) ??
			this.openRequest ??
			requests.findLast((request) => request.answer === undefined) ??
			null
		);
	}

	readByAgent(notes: readonly ReviewNote[], request?: ReviewRequest): void {
		for (const note of notes) this.#readByAgent.set(note.id, askedInNote(note));
		if (request?.id === this.#askedId && request?.answer !== undefined) this.#askedId = null;
	}

	/** The note as it is now, when the person changed it after an agent last read it. */
	changedSinceRead(id: string): ReviewNote | null {
		const note = this.data.notes.find((entry) => entry.id === id);
		const read = this.#readByAgent.get(id);
		return note && read !== undefined && read !== askedInNote(note) ? note : null;
	}

	#update(change: (review: ProjectReview) => ProjectReview): void {
		editorSession.setReview(change(this.data));
		for (const wake of this.#waiting) wake();
	}

	#patchNote(id: string, change: (note: ReviewNote) => ReviewNote): boolean {
		if (!this.data.notes.some((note) => note.id === id)) return false;
		this.#update((review) => ({
			...review,
			notes: review.notes.map((note) => (note.id === id ? change(note) : note))
		}));
		return true;
	}

	addNote(input: {
		text: string;
		author: ReviewAuthor;
		frame: number;
		area?: ReviewNoteArea;
		itemId?: string;
	}): ReviewNote {
		const named = input.itemId ? timelineStore.itemById.get(input.itemId) : undefined;
		const target =
			named ??
			(input.area ? layersAt(input.frame, input.area)[0] : undefined) ??
			footageAt(timelineStore.items, timelineStore.tracks, input.frame);
		const note: ReviewNote = {
			id: crypto.randomUUID(),
			sequenceId: sequenceStore.activeSequenceId,
			frame: input.frame,
			...(target && { anchor: anchorTo(target, input.frame, timelineStore.fps) }),
			...(input.area && { area: input.area }),
			author: input.author,
			text: input.text,
			createdAt: Date.now(),
			replies: []
		};
		this.#update((review) => ({ ...review, notes: [...review.notes, note] }));
		return note;
	}

	/** Adds an answer. One from the person means the note is not done yet. */
	reply(id: string, author: ReviewAuthor, text: string): boolean {
		return this.#patchNote(id, ({ doneAt, ...note }) => ({
			...note,
			...(author === 'agent' && doneAt !== undefined && { doneAt }),
			replies: [...note.replies, { id: crypto.randomUUID(), author, text, createdAt: Date.now() }]
		}));
	}

	setDone(id: string, done: boolean): boolean {
		return this.#patchNote(id, ({ doneAt: _before, ...note }) =>
			done ? { ...note, doneAt: Date.now() } : note
		);
	}

	setText(id: string, text: string): boolean {
		return this.#patchNote(id, (note) => ({ ...note, text }));
	}

	remove(id: string): void {
		if (this.selectedId === id) this.selectedId = null;
		this.#update((review) => ({
			...review,
			notes: review.notes.filter((note) => note.id !== id)
		}));
	}

	/** Puts back a note removed by mistake. */
	restore(note: ReviewNote): void {
		if (this.data.notes.some((entry) => entry.id === note.id)) return;
		this.#update((review) => ({ ...review, notes: [...review.notes, note] }));
	}

	/** Asks the person for an answer. It takes the place of an open or older one of its stage. */
	request(stage: ReviewStage, message?: string): ReviewRequest {
		const sequenceId = sequenceStore.activeSequenceId;
		const request: ReviewRequest = {
			id: crypto.randomUUID(),
			sequenceId,
			stage,
			...(message && { message }),
			requestedAt: Date.now()
		};
		this.#update((review) => ({
			...review,
			requests: [
				...review.requests.filter(
					(entry) =>
						entry.sequenceId !== sequenceId || (entry.answer !== undefined && entry.stage !== stage)
				),
				request
			]
		}));
		this.#askedId = request.id;
		return request;
	}

	answer(id: string, answer: 'approved' | 'changes'): void {
		this.#update((review) => ({
			...review,
			requests: review.requests.map((request) =>
				request.id === id ? { ...request, answer, answeredAt: Date.now() } : request
			)
		}));
	}

	/** Resolves when this question is answered, replaced or gone, or after `ms`. */
	async waitForAnswer(id: string, ms: number): Promise<void> {
		const open = () =>
			this.data.requests.some((request) => request.id === id && request.answer === undefined);
		if (!open() || ms <= 0) return;
		await new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				this.#waiting.delete(wake);
				resolve();
			};
			const wake = () => {
				if (!open()) finish();
			};
			const timer = setTimeout(finish, ms);
			this.#waiting.add(wake);
		});
	}

	holdMoment(): void {
		editorSession.pausePlayback();
		this.draftFrame ??= timelineStore.currentFrame;
	}

	clearDraft(): void {
		this.drawing = false;
		this.draftArea = null;
		this.draftFrame = null;
		this.draftText = '';
		this.focusComposer = false;
	}

	startNote(area: ReviewNoteArea | null = null): void {
		this.selectedId = null;
		this.draftArea = area;
	}

	/** Forgets what was being written, shown or read, for another project. */
	reset(): void {
		this.clearDraft();
		this.selectedId = null;
		this.#readByAgent.clear();
		this.#askedId = null;
		for (const wake of this.#waiting) wake();
	}
}

export const reviewStore = new ReviewStore();
