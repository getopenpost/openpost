/*
 * Notes and approvals of the open project. They are saved with it but are not edits: nothing here
 * touches undo or the authored revision.
 */
import { editorSession } from '../editor.svelte';
import type { TimelineItem } from '../project/types';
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

/** Layers under an area of the picture at a frame, top first. */
export function layersAt(frame: number, area?: ReviewNoteArea): TimelineItem[] {
	const canvas = { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
	return layersUnderArea(
		pictureLayersAt(timelineStore.items, timelineStore.tracks, frame),
		area,
		canvas,
		(item) =>
			resolvedTransformForItem(resolveAnimatedItemAt(item, frame), canvas.width, canvas.height)
	);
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

	get data(): ProjectReview {
		return editorSession.project?.review ?? EMPTY;
	}

	readonly #sequenceId = $derived(sequenceStore.activeSequenceId);

	/** Notes of the open sequence, in the order they play. */
	readonly notes = $derived.by((): PlacedNote[] =>
		this.data.notes
			.filter((note) => note.sequenceId === this.#sequenceId)
			.map((note) => ({ note, place: placeOfNote(note, timelineStore.items, timelineStore.fps) }))
			.sort((a, b) => a.place.frame - b.place.frame || a.note.createdAt - b.note.createdAt)
	);
	readonly openNotes = $derived(this.notes.filter(({ note }) => note.doneAt === undefined));
	readonly doneNotes = $derived(this.notes.filter(({ note }) => note.doneAt !== undefined));

	/** The question that waits for an answer in the open sequence. */
	readonly openRequest = $derived(
		this.data.requests.findLast(
			(request) => request.sequenceId === this.#sequenceId && request.answer === undefined
		) ?? null
	);

	#update(change: (review: ProjectReview) => ProjectReview): void {
		editorSession.setReview(change(this.data));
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

	reply(id: string, author: ReviewAuthor, text: string): boolean {
		return this.#patchNote(id, (note) => ({
			...note,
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
		return request;
	}

	answer(id: string, answer: 'approved' | 'changes'): void {
		this.#update((review) => ({
			...review,
			requests: review.requests.map((request) =>
				request.id === id ? { ...request, answer, answeredAt: Date.now() } : request
			)
		}));
		for (const wake of this.#waiting) wake();
	}

	/** Resolves when the open question is answered or replaced, or after `ms`. */
	async waitForAnswer(ms: number): Promise<void> {
		if (!this.openRequest || ms <= 0) return;
		await new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				this.#waiting.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, ms);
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

	/** Forgets what was being written or shown, for another project. */
	reset(): void {
		this.clearDraft();
		this.selectedId = null;
		for (const wake of this.#waiting) wake();
	}
}

export const reviewStore = new ReviewStore();
