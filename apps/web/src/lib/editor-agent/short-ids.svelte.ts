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
const OWN_ID = /"id":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g;
const FULL_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Eight characters on their own: not a colour, and not the start of a whole id. */
const WRITTEN_ID = /(?<![\w#-])[0-9a-f]{8}(?![\w-])/g;
const FULL_REVISION = /\b[0-9a-f]{64}\b/g;

type Handle = (request: EditorAgentRequest) => Promise<Record<string, unknown>>;

const idsByPart = new WeakMap<object, string[]>();

/** Ids of the objects in one raw collection, which every edit replaces as a whole. */
function ownIDs(part: object): string[] {
	let ids = idsByPart.get(part);
	if (!ids) {
		ids = readIDs(part);
		idsByPart.set(part, ids);
	}
	return ids;
}

function readIDs(value: unknown): string[] {
	return [...(JSON.stringify(value) ?? '').matchAll(OWN_ID)].map((match) => match[1]!);
}

/** The project's own objects by the start of their id. */
function objectIDs(): Map<string, Set<string>> {
	const byStart = new Map<string, Set<string>>();
	const { rootTimeline, compositions } = sequenceStore.snapshotRegistry();
	for (const id of [
		...[
			timelineStore.items,
			timelineStore.tracks,
			timelineStore.markers,
			transitionsStore.list,
			rootTimeline,
			compositions
		].flatMap(ownIDs),
		...readIDs(editorSession.project?.review)
	]) {
		const start = id.slice(0, SHORT_ID);
		const same = byStart.get(start);
		if (same) same.add(id);
		else byStart.set(start, new Set([id]));
	}
	return byStart;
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
				const same = new Set([...(before.get(start) ?? []), ...(after.get(start) ?? [])]);
				return same.size === 1 && same.has(id) ? start : id;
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
