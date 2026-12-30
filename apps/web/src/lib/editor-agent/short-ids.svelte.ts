/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-object-parameters, anti-slop/require-safety-comment-for-type-assertion -- Requests and replies are open JSON records of the MCP contract; every string in them can hold an id. */
/*
 * Ids as an outside agent reads and writes them: the first eight characters, the way git shortens
 * commits. They need no list that a reload could lose, and two objects that share a beginning keep
 * their whole ids. Only the project's own objects are shortened. Media and exports keep theirs,
 * because other tools take those ids too.
 */
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import {
	AFTER_RESPONSE,
	EditorAgentOperationError,
	type EditorAgentRequest
} from './browser-relay';
import { videoAgentRevision } from './video-revision.svelte';

const SHORT_ID = 8;
const SHORT_REVISION = 12;
const REVISION_FIELDS = ['revision', 'before_revision', 'after_revision'];
const FULL_ID_EXACT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FULL_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Eight characters on their own: not a colour, and not the start of a whole id. */
const WRITTEN_ID = /(?<![\w#-])[0-9a-f]{8}(?![\w-])/g;
const FULL_REVISION = /\b[0-9a-f]{64}\b/g;

type Handle = (request: EditorAgentRequest) => Promise<Record<string, unknown>>;

const idsByPart = new WeakMap<object, string[]>();

function collectObjectIDs(value: unknown, out: string[]): void {
	if (!value || typeof value !== 'object') return;
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const entry = value[i];
			if (entry && typeof entry === 'object') collectObjectIDs(entry, out);
		}
		return;
	}
	const record = value as Record<string, unknown>;
	const ownId = record.id;
	if (typeof ownId === 'string' && ownId.length === 36 && FULL_ID_EXACT.test(ownId)) {
		out.push(ownId);
	}
	for (const key in record) {
		if (key === 'id') continue;
		const entry = record[key];
		if (entry && typeof entry === 'object') collectObjectIDs(entry, out);
	}
}

/** Ids of the objects in one raw collection, which every edit replaces as a whole. */
function ownIDs(part: object | null | undefined): string[] {
	if (!part) return [];
	let ids = idsByPart.get(part);
	if (!ids) {
		ids = [];
		if (Array.isArray(part)) {
			for (let i = 0; i < part.length; i++) {
				const entry = part[i];
				if (!entry || typeof entry !== 'object') continue;
				let entryIds = idsByPart.get(entry);
				if (!entryIds) {
					entryIds = [];
					collectObjectIDs(entry, entryIds);
					idsByPart.set(entry, entryIds);
				}
				for (let j = 0; j < entryIds.length; j++) ids.push(entryIds[j]!);
			}
		} else {
			collectObjectIDs(part, ids);
		}
		idsByPart.set(part, ids);
	}
	return ids;
}

function readIDs(value: unknown): string[] {
	if (!value || typeof value !== 'object') return [];
	const ids: string[] = [];
	collectObjectIDs(value, ids);
	return ids;
}

let cachedRefs: readonly unknown[] | null = null;
let cachedByStart: Map<string, Set<string>> | null = null;

/** The project's own objects by the start of their id. */
function objectIDs(): Map<string, Set<string>> {
	const { rootTimeline, compositions } = sequenceStore.snapshotRegistry();
	const items = timelineStore.items;
	const tracks = timelineStore.tracks;
	const markers = timelineStore.markers;
	const transitions = transitionsStore.list;
	const review = editorSession.project?.review;
	if (
		cachedByStart &&
		cachedRefs &&
		cachedRefs[0] === items &&
		cachedRefs[1] === tracks &&
		cachedRefs[2] === markers &&
		cachedRefs[3] === transitions &&
		cachedRefs[4] === rootTimeline &&
		cachedRefs[5] === compositions &&
		cachedRefs[6] === review
	) {
		return cachedByStart;
	}
	const byStart = new Map<string, Set<string>>();
	const addList = (ids: readonly string[]) => {
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i]!;
			const start = id.slice(0, SHORT_ID);
			const same = byStart.get(start);
			if (same) same.add(id);
			else byStart.set(start, new Set([id]));
		}
	};
	addList(ownIDs(items));
	addList(ownIDs(tracks));
	addList(ownIDs(markers));
	addList(ownIDs(transitions));
	addList(ownIDs(rootTimeline));
	addList(ownIDs(compositions));
	addList(readIDs(review));
	cachedRefs = [items, tracks, markers, transitions, rootTimeline, compositions, review];
	cachedByStart = byStart;
	return byStart;
}

function canShortenID(
	id: string,
	start: string,
	before: ReadonlyMap<string, ReadonlySet<string>>,
	after: ReadonlyMap<string, ReadonlySet<string>>
): boolean {
	const b = before.get(start);
	const a = after === before ? undefined : after.get(start);
	let matched = false;
	if (b) {
		for (const candidate of b) {
			if (candidate !== id) return false;
			matched = true;
		}
	}
	if (a) {
		for (const candidate of a) {
			if (candidate !== id) return false;
			matched = true;
		}
	}
	return matched;
}

/** A copy of a JSON value with every string rewritten, field names included. */
function rewrite(value: unknown, text: (value: string) => string): unknown {
	if (typeof value === 'string') return text(value);
	if (Array.isArray(value)) return value.map((entry) => rewrite(entry, text));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				text(key),
				key.endsWith('_base64') ? entry : rewrite(entry, text)
			])
		);
	return value;
}

function expandID(short: string, known: ReadonlyMap<string, ReadonlySet<string>>): string {
	const matches = known.get(short);
	if (!matches) return short;
	const [id, another] = matches;
	if (another)
		throw new EditorAgentOperationError(
			'ambiguous_id',
			`${short} is the start of several ids: ${[...matches].join(', ')}. Use the whole id.`
		);
	return id!;
}

/** Runs an outside agent's request with whole ids and answers with short ones. */
export async function withShortIDs(
	request: EditorAgentRequest,
	handle: Handle
): Promise<Record<string, unknown>> {
	const before = objectIDs();
	const args = rewrite(request.arguments, (text) =>
		text.replace(WRITTEN_ID, (short) => expandID(short, before))
	) as Record<string, unknown>;
	const expected = args.expected_revision;
	if (typeof expected === 'string' && expected.length >= SHORT_REVISION) {
		const current = await videoAgentRevision();
		if (current.startsWith(expected)) args.expected_revision = current;
	}
	// Ids of what the request removes are still in its reply, so both states count.
	const shorten = () => {
		const after = objectIDs();
		return (text: string) =>
			text.replace(FULL_ID, (id) => {
				const start = id.slice(0, SHORT_ID);
				return canShortenID(id, start, before, after) ? start : id;
			});
	};
	try {
		const result = await handle({ ...request, arguments: args });
		const reply = rewrite(result, shorten()) as Record<string, unknown>;
		for (const field of REVISION_FIELDS) {
			const revision = reply[field];
			if (typeof revision === 'string') reply[field] = revision.slice(0, SHORT_REVISION);
		}
		if (AFTER_RESPONSE in result)
			Object.assign(reply, { [AFTER_RESPONSE]: result[AFTER_RESPONSE] });
		return reply;
	} catch (error) {
		if (!(error instanceof EditorAgentOperationError)) throw error;
		const message = shorten()(error.message).replace(FULL_REVISION, (revision) =>
			revision.slice(0, SHORT_REVISION)
		);
		throw new EditorAgentOperationError(error.code, message);
	}
}
