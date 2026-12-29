import type { ScreenshotDocument } from '@openpost/query-catalog';
import { EditorHistory } from '#lib/editor-history.ts';
import { m } from '#lib/paraglide/messages.js';

interface Snapshot {
	document: ScreenshotDocument;
	key: string;
}

type Conversation = NonNullable<ScreenshotDocument['conversation']>;
type Meme = NonNullable<ScreenshotDocument['meme']>;
type Receipt = NonNullable<ScreenshotDocument['receipt']>;
type StatusPage = NonNullable<ScreenshotDocument['status_page']>;

function stringChangeBytes(previous: string | undefined, next: string | undefined): number {
	if (previous === next) return 0;
	return next === undefined ? 8 : 16 + next.length * 2;
}

function scalarChangeBytes<T extends string | number | boolean>(
	previous: T | undefined,
	next: T | undefined
): number {
	return previous === next ? 0 : 8;
}

function stringTupleChangeBytes(
	previous: readonly (string | undefined)[] | undefined,
	next: readonly (string | undefined)[]
): number {
	let bytes = 0;
	for (let i = 0; i < next.length; i += 1) {
		bytes += stringChangeBytes(previous?.[i], next[i]);
	}
	return bytes;
}

function listChangeBytes<T>(
	previous: readonly T[] | undefined,
	next: readonly T[],
	measure: (before: T | undefined, after: T) => number
): number {
	if (previous === next) return 0;
	let bytes = 32;
	for (let i = 0; i < next.length; i += 1) {
		bytes += 16 + measure(previous?.[i], next[i]);
	}
	return bytes;
}

function conversationStrings(value: Conversation): readonly (string | undefined)[] {
	return [value.name, value.read_receipt, value.self_id, value.timestamp];
}

function personChangeBytes(
	a: Conversation['people'][number] | undefined,
	b: Conversation['people'][number]
): number {
	if (a === b) return 0;
	return (
		32 +
		stringTupleChangeBytes(a && [a.id, a.name, a.avatar_media_id], [
			b.id,
			b.name,
			b.avatar_media_id
		])
	);
}

function messageChangeBytes(
	a: Conversation['messages'][number] | undefined,
	b: Conversation['messages'][number]
): number {
	if (a === b) return 0;
	return (
		32 +
		stringTupleChangeBytes(a && [a.id, a.sender_id, a.text, a.image_media_id], [
			b.id,
			b.sender_id,
			b.text,
			b.image_media_id
		])
	);
}

function conversationChangeBytes(
	previous: Conversation | undefined,
	next: Conversation | undefined
): number {
	if (previous === next) return 0;
	if (!next) return 8;
	return (
		32 +
		stringTupleChangeBytes(previous && conversationStrings(previous), conversationStrings(next)) +
		scalarChangeBytes(previous?.show_header, next.show_header) +
		listChangeBytes(previous?.people, next.people, personChangeBytes) +
		listChangeBytes(previous?.messages, next.messages, messageChangeBytes)
	);
}

function memeStrings(value: Meme): readonly (string | undefined)[] {
	return [value.alt_text, value.format, value.name, value.parent_media_id, value.template_id];
}

function memeChangeBytes(previous: Meme | undefined, next: Meme | undefined): number {
	if (previous === next) return 0;
	if (!next) return 8;
	return (
		32 +
		stringTupleChangeBytes(previous && memeStrings(previous), memeStrings(next)) +
		scalarChangeBytes(previous?.overlay_slots, next.overlay_slots) +
		listChangeBytes(previous?.captions, next.captions, stringChangeBytes) +
		listChangeBytes(previous?.overlay_media_ids, next.overlay_media_ids, stringChangeBytes)
	);
}

function receiptStrings(value: Receipt): readonly (string | undefined)[] {
	return [
		value.address,
		value.business,
		value.currency,
		value.custom_total,
		value.footer,
		value.order,
		value.timestamp
	];
}

function receiptItemChangeBytes(
	a: Receipt['items'][number] | undefined,
	b: Receipt['items'][number]
): number {
	if (a === b) return 0;
	return (
		32 +
		stringTupleChangeBytes(a && [a.id, a.name], [b.id, b.name]) +
		scalarChangeBytes(a?.amount_cents, b.amount_cents) +
		scalarChangeBytes(a?.quantity, b.quantity)
	);
}

function receiptChangeBytes(previous: Receipt | undefined, next: Receipt | undefined): number {
	if (previous === next) return 0;
	if (!next) return 8;
	return (
		32 +
		stringTupleChangeBytes(previous && receiptStrings(previous), receiptStrings(next)) +
		scalarChangeBytes(previous?.tax_percent, next.tax_percent) +
		listChangeBytes(previous?.items, next.items, receiptItemChangeBytes)
	);
}

function statusStrings(value: StatusPage): readonly (string | undefined)[] {
	return [value.headline, value.name, value.severity];
}

function statusUpdateChangeBytes(
	a: StatusPage['updates'][number] | undefined,
	b: StatusPage['updates'][number]
): number {
	if (a === b) return 0;
	return (
		32 +
		stringTupleChangeBytes(a && [a.id, a.stage, a.text, a.timestamp], [
			b.id,
			b.stage,
			b.text,
			b.timestamp
		])
	);
}

function statusPageChangeBytes(
	previous: StatusPage | undefined,
	next: StatusPage | undefined
): number {
	if (previous === next) return 0;
	if (!next) return 8;
	return (
		32 +
		stringTupleChangeBytes(previous && statusStrings(previous), statusStrings(next)) +
		listChangeBytes(previous?.updates, next.updates, statusUpdateChangeBytes)
	);
}

/** Fields replace only their edited branch. Charge history for new objects and strings. */
function changedBytes(previous: ScreenshotDocument, next: ScreenshotDocument): number {
	if (previous === next) return 0;
	return (
		32 +
		stringTupleChangeBytes(
			[
				previous.appearance,
				previous.frame,
				previous.template_id,
				previous.text_size,
				previous.title
			],
			[next.appearance, next.frame, next.template_id, next.text_size, next.title]
		) +
		scalarChangeBytes(previous.schema_version, next.schema_version) +
		conversationChangeBytes(previous.conversation, next.conversation) +
		memeChangeBytes(previous.meme, next.meme) +
		receiptChangeBytes(previous.receipt, next.receipt) +
		statusPageChangeBytes(previous.status_page, next.status_page)
	);
}

/** Shared history restores the very same snapshot, including its preview cache key. */
export class ScreenshotDraft {
	#history = new EditorHistory<Snapshot>((value) => value);
	#sequence = 0;
	current: Snapshot;
	saved: Snapshot;

	constructor(document: ScreenshotDocument) {
		this.current = $state.raw({ document, key: '0' });
		this.saved = $state.raw(this.current);
	}

	get dirty() {
		return this.current !== this.saved;
	}

	get canUndo() {
		void this.current;
		return this.#history.canUndo;
	}

	get canRedo() {
		void this.current;
		return this.#history.canRedo;
	}

	update(document: ScreenshotDocument, coalesceKey?: string) {
		if (document === this.current.document) return;
		const next = { document, key: String(++this.#sequence) };
		this.#history.checkpointShared(
			m.templates_edit(),
			this.current,
			next,
			changedBytes(this.current.document, document),
			coalesceKey
		);
		this.current = next;
	}

	undo() {
		this.current = this.#history.undo(this.current);
	}

	redo() {
		this.current = this.#history.redo(this.current);
	}
}
