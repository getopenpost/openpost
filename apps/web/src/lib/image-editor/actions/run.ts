/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-returns, anti-slop/no-known-value-widening -- Agent arguments arrive as untrusted JSON; each action's zod schema parses them and this module reports every failing field. */
/*
 * Runs a list of Image Editor actions as one undoable change. The list is tried on
 * the open document first, so every problem is known before anything is kept.
 */
import { z } from 'zod';
import { readActionReference } from '#lib/editor-agent/action-references.ts';
import type { ImageEditorController } from '../editor.svelte';
import { validateImageEditorDocument } from '../document';
import type { ImageEditorDocument } from '../types';
import { findImageAction, imageActions } from './registry';
import { loadActionResources } from './resources';
import { ImageActionError, type ImageActionContext, type ImageActionServices } from './types';

export const MAX_IMAGE_ACTIONS = 50;

export interface RequestedAction {
	kind: string;
	args: unknown;
	ref?: string;
}

export interface ActionProblem {
	index: number;
	kind: string;
	code: string;
	message: string;
}

interface ImageActionsOutcome {
	status: 'committed' | 'no_change' | 'valid' | 'invalid';
	results: Record<string, unknown>[];
	problems: ActionProblem[];
}

/** An action leaned on one that already failed, which is reported on its own. */
class DependentActionError extends Error {}

/** Thrown to undo a pass that must not be kept. */
class DiscardPass extends Error {}

function resolveActionReferences(
	value: unknown,
	results: ReadonlyMap<string, Record<string, unknown> | null>,
	names: ReadonlySet<string>
): unknown {
	if (typeof value === 'string') {
		const reference = readActionReference(value, names);
		if (!reference) return value;
		const source = results.get(reference.source);
		if (source === null) throw new DependentActionError();
		if (source === undefined)
			throw new ImageActionError(
				'invalid_operation',
				`${value} refers to no earlier action; use $<position>.id, counted from 1, or $<ref>.id`
			);
		let current: unknown = source;
		for (const key of reference.path)
			current =
				current && typeof current === 'object'
					? // SAFETY: a non-null object may be read by any key; a missing one gives undefined.
						(current as Record<string, unknown>)[key]
					: undefined;
		// "$title" alone means the thing that action made.
		if (current === source) current = source.id;
		if (current === undefined || current === null)
			throw new ImageActionError(
				'invalid_operation',
				`${value} is not in the result of that action, which has: ${Object.keys(source)
					.filter((key) => key !== 'index' && key !== 'kind')
					.join(', ')}`
			);
		return current;
	}
	if (Array.isArray(value))
		return value.map((entry) => resolveActionReferences(entry, results, names));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				key,
				resolveActionReferences(entry, results, names)
			])
		);
	return value;
}

function pathText(path: readonly PropertyKey[]): string {
	return path.reduce<string>(
		(text, part) =>
			typeof part === 'number'
				? `${text}[${part}]`
				: text
					? `${text}.${String(part)}`
					: String(part),
		''
	);
}

/** One line per wrong field. A value that may take several forms is judged by the closest one. */
export function schemaProblems(
	issues: readonly z.core.$ZodIssue[],
	prefix: readonly PropertyKey[] = []
): string[] {
	return issues.flatMap((issue) => {
		const path = [...prefix, ...issue.path];
		if (issue.code === 'invalid_union' && issue.errors.length) {
			const branches = issue.errors.map((branch) => schemaProblems(branch, path));
			const depth = (branch: readonly z.core.$ZodIssue[]) =>
				branch.reduce(
					(sum, entry) =>
						sum +
						(entry.code === 'unrecognized_keys' ? entry.keys.length : 1) +
						(entry.code === 'invalid_type' && !entry.path.length ? 20 : 0),
					0
				);
			const [best] = issue.errors
				.map((branch, index) => ({ weight: depth(branch), text: branches[index]! }))
				.toSorted((left, right) => left.weight - right.weight);
			return best!.text;
		}
		const where = pathText(path);
		return [`${where ? `${where}: ` : ''}${issue.message}`];
	});
}

function closestActions(id: string): string[] {
	const [family, name = ''] = id.toLowerCase().split('.');
	return imageActions
		.map((action) => action.id)
		.filter((candidate) => {
			const [otherFamily, other = ''] = candidate.split('.');
			return (
				otherFamily === family ||
				(name.length > 2 && (other.includes(name) || name.includes(other)))
			);
		})
		.slice(0, 12);
}

export async function runImageActions({
	editor,
	services,
	actions,
	dryRun = false,
	requestKey,
	assertCurrent,
	load = loadActionResources
}: {
	editor: ImageEditorController;
	services: ImageActionServices | null;
	actions: RequestedAction[];
	dryRun?: boolean;
	requestKey: string;
	/** Throws when the design changed while something was loading. */
	assertCurrent: () => void;
	load?: typeof loadActionResources;
}): Promise<ImageActionsOutcome> {
	const { resources, measure } = await load(editor, actions);
	assertCurrent();

	const names = new Set(actions.flatMap(({ ref }) => (ref ? [ref] : [])));

	/** Results of slow work by the order in which the actions ask for it. */
	const done = new Map<number, unknown>();

	const pass = () => {
		const problems: ActionProblem[] = [];
		const results: Record<string, unknown>[] = [];
		const byKey = new Map<string, Record<string, unknown> | null>();
		const waiting: { slot: number; index: number; work: () => Promise<unknown> }[] = [];
		const after: { index: number; work: () => Promise<Record<string, unknown>> }[] = [];
		const view = {
			page: editor.activePageID,
			layers: editor.selectedLayerIDs
		};
		let shown: string | null = null;
		let slot = 0;
		for (const [index, requested] of actions.entries()) {
			const report = (code: string, message: string) =>
				problems.push({ index, kind: requested.kind, code, message });
			const fail = () => {
				byKey.set(String(index + 1), null);
				if (requested.ref) byKey.set(requested.ref, null);
			};
			const action = findImageAction(requested.kind);
			if (!action) {
				const close = closestActions(requested.kind);
				report(
					'unknown_command',
					`Unknown command ${requested.kind}.${close.length ? ` Did you mean ${close.join(', ')}?` : ''} editor_reference with kind "command" lists every command.`
				);
				fail();
				continue;
			}
			const before: ImageEditorDocument | null = editor.document;
			const context: ImageActionContext = {
				editor,
				resources,
				services,
				measure,
				requestKey: `${requestKey}:${index}`,
				slow: <T>(work: () => Promise<T>) => {
					const own = slot++;
					if (!done.has(own)) {
						waiting.push({ slot: own, index, work });
						return undefined;
					}
					// SAFETY: slots are asked for in the same order on every pass, so this is what `work` gave.
					return done.get(own) as T;
				},
				after: (work) => after.push({ index, work }),
				show: (pageID) => (shown = pageID)
			};
			try {
				const args = resolveActionReferences(requested.args ?? {}, byKey, names);
				const parsed = action.args.safeParse(args);
				if (!parsed.success) {
					const lines = schemaProblems(parsed.error.issues).slice(0, 12);
					const unknown = parsed.error.issues.some(
						({ code, path }) => code === 'unrecognized_keys' && !path.length
					);
					if (unknown && action.args instanceof z.ZodObject)
						lines.push(`Arguments: ${Object.keys(action.args.shape).join(', ')}`);
					for (const message of lines) report('invalid_operation', message);
					fail();
					continue;
				}
				const result = action.run(context, parsed.data);
				const entry: Record<string, unknown> = {
					index,
					kind: requested.kind,
					...(requested.ref && { ref: requested.ref }),
					...(!('id' in result) && Array.isArray(result.ids) && { id: result.ids[0] }),
					...result
				};
				results.push(entry);
				byKey.set(String(index + 1), entry);
				if (requested.ref) byKey.set(requested.ref, entry);
			} catch (error) {
				editor.document = before;
				if (!(error instanceof DependentActionError)) {
					const message = error instanceof Error ? error.message : 'The action failed';
					const bare = /(?:Layer|Page) (\$\d+) does not exist/.exec(message)?.[1];
					report(
						error instanceof ImageActionError ? error.code : 'invalid_operation',
						bare ? `Write "${bare}.id" for the result of an earlier action` : message
					);
				}
				fail();
			}
		}
		if (!problems.length && editor.document)
			for (const message of new Set(validateImageEditorDocument(editor.document)))
				problems.push({
					index: actions.length - 1,
					kind: actions.at(-1)!.kind,
					code: 'invalid_operation',
					message
				});
		const pages = editor.document?.pages ?? [];
		const page = [shown, view.page].find((id) => pages.some((entry) => entry.id === id));
		editor.activePageID = page ?? pages[0]?.id ?? '';
		editor.selectedLayerIDs =
			editor.activePageID === view.page
				? view.layers.filter((id) => editor.activePage?.layers.some((layer) => layer.id === id))
				: [];
		return { problems, results, waiting, after };
	};

	for (;;) {
		let outcome!: ReturnType<typeof pass>;
		try {
			editor.runAtomicEdits('Editor agent edit', () => {
				outcome = pass();
				if (outcome.problems.length || dryRun || outcome.waiting.length) throw new DiscardPass();
			});
		} catch (error) {
			if (!(error instanceof DiscardPass))
				throw new ImageActionError(
					'editor_busy',
					error instanceof Error ? error.message : 'Image Editor is busy'
				);
		}
		const { problems, results, waiting, after } = outcome;
		if (problems.length) return { status: 'invalid', results: [], problems };
		if (dryRun) return { status: 'valid', results, problems };
		if (waiting.length) {
			// One at a time: background removal and generation each want the whole machine.
			const [next] = waiting;
			done.set(next!.slot, await next!.work());
			assertCurrent();
			continue;
		}
		for (const step of after) {
			const entry = results.find((result) => result.index === step.index)!;
			try {
				Object.assign(entry, await step.work());
			} catch (error) {
				// The edits are already in the design, so this is a result and not a failed request.
				entry.error = error instanceof Error ? error.message : 'This step failed';
			}
		}
		return { status: 'committed', results, problems };
	}
}
