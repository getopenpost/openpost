/*
 * Review notes and approvals travel with the project but are not edits: they stay out of
 * undo, the authored revision and exports, so a note never blocks an agent's work or an undo.
 */

export type ReviewAuthor = 'person' | 'agent';

export interface ReviewReply {
	id: string;
	author: ReviewAuthor;
	text: string;
	createdAt: number;
}

/**
 * What the note's moment belongs to, so the note follows it through cuts and moves.
 * `sourceSeconds` is a time in the media; `offset` is project frames from the clip's start.
 */
export interface ReviewNoteAnchor {
	itemId: string;
	offset: number;
	mediaId?: string;
	sourceSeconds?: number;
}

/** Fractions of the picture, from its top left corner. A spot has no width or height. */
export interface ReviewNoteArea {
	x: number;
	y: number;
	width?: number;
	height?: number;
}

export interface ReviewNote {
	id: string;
	/** Null for the main sequence. */
	sequenceId: string | null;
	/** Where the note was left. `anchor` says where that moment is now. */
	frame: number;
	anchor?: ReviewNoteAnchor;
	area?: ReviewNoteArea;
	author: ReviewAuthor;
	text: string;
	createdAt: number;
	replies: ReviewReply[];
	doneAt?: number;
}

export type ReviewStage = 'cut' | 'storyboard' | 'final';

/** An agent asking for an answer before it goes on. A new request replaces the open one. */
export interface ReviewRequest {
	id: string;
	sequenceId: string | null;
	stage: ReviewStage;
	message?: string;
	requestedAt: number;
	answer?: 'approved' | 'changes';
	answeredAt?: number;
}

export interface ProjectReview {
	notes: ReviewNote[];
	requests: ReviewRequest[];
}
