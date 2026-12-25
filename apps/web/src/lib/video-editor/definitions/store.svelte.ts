/*
 * The definitions of the open project: saving versions, removing, bringing in
 * definitions from files and the library, and moving clips to a new version.
 */
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { definitionByReference, projectDefinitions, yourDefinitions } from './project';
import { registerDefinition } from './runtime';
import { MAX_DEFINITIONS_LENGTH, readDefinition } from './schema';
import { extractUniforms } from './shader-source';
import {
	definitionReference,
	type CustomDefinition,
	type DefinitionParameter,
	type DefinitionProblem
} from './types';
import { itemWithReferences, referencesIn, transitionWithReferences } from './usage';

type Draft<T> = T extends CustomDefinition
	? Omit<T, 'id' | 'version' | 'createdAt' | 'removed'>
	: never;
export type DefinitionDraft = Draft<CustomDefinition>;

export type SavedDefinition =
	| { ok: true; definition: CustomDefinition; reference: string }
	| { ok: false; problems: DefinitionProblem[] };

/** References used in the open sequence and every other one of the project. */
export function referencesInProject(): Set<string> {
	const active = sequenceStore.activeSequenceId;
	const root = sequenceStore.projectTimeline();
	return referencesIn([
		{ items: timelineStore.items, transitions: transitionsStore.list },
		...(active === null ? [] : [root]),
		...sequenceStore.compositions.filter(({ id }) => id !== active)
	]);
}

/** `uniform` lines become settings; a setting declared by hand keeps its label and range. */
export function draftWithSettings(draft: DefinitionDraft): DefinitionDraft {
	if (draft.kind === 'shape-transition') return draft;
	const { source, parameters } = extractUniforms(draft.source);
	const declared = new Map(draft.parameters.map((parameter) => [parameter.name, parameter]));
	const merged = parameters.map((found): DefinitionParameter => {
		const known = declared.get(found.name);
		declared.delete(found.name);
		return known ? { ...known, glsl: known.glsl ?? found.glsl } : found;
	});
	return { ...draft, source, parameters: [...merged, ...declared.values()] };
}

function newFamilyId(name: string): string {
	const words = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40);
	return `${words || 'custom'}-${crypto.randomUUID().slice(0, 8)}`;
}

/** A definition ready to test or save: the next version of `familyId`, or the first of its own. */
export function definitionFromDraft(draft: DefinitionDraft, familyId?: string): CustomDefinition {
	const versions = projectDefinitions().filter(({ id }) => id === familyId);
	return {
		...draftWithSettings(draft),
		id: familyId ?? newFamilyId(draft.name),
		version: Math.max(0, ...versions.map(({ version }) => version)) + 1,
		createdAt: Date.now()
	};
}

/** Checks, compiles and times a definition, then makes it available to every renderer. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- readDefinition parses it first.
export async function admitDefinition(value: unknown): Promise<SavedDefinition> {
	const reading = readDefinition(value);
	if (!reading.ok) return reading;
	const problems = await registerDefinition(reading.definition);
	return problems.length > 0
		? { ok: false, problems }
		: {
				ok: true,
				definition: reading.definition,
				reference: definitionReference(reading.definition)
			};
}

function append(added: readonly CustomDefinition[]): DefinitionProblem[] {
	const next = [...projectDefinitions(), ...added];
	if (JSON.stringify(next).length > MAX_DEFINITIONS_LENGTH)
		return [{ message: m.video_editor_definition_error_project_full() }];
	editorSession.setDefinitions(next);
	return [];
}

export async function saveDefinition(
	draft: DefinitionDraft,
	familyId?: string
): Promise<SavedDefinition> {
	const projectId = editorSession.project?.id;
	const saved = await admitDefinition(definitionFromDraft(draft, familyId));
	if (!saved.ok) return saved;
	if (!projectId || editorSession.project?.id !== projectId)
		return {
			ok: false,
			problems: [{ message: m.video_editor_command_reason_unavailable() }]
		};
	const problems = append([saved.definition]);
	return problems.length > 0 ? { ok: false, problems } : saved;
}

/** Takes a family out of the gallery. Clips that use it keep it. */
export function removeDefinition(id: string): boolean {
	const definitions = projectDefinitions();
	if (!definitions.some((entry) => entry.id === id && !entry.removed)) return false;
	editorSession.setDefinitions(
		definitions.map((entry) => (entry.id === id ? { ...entry, removed: true } : entry))
	);
	return true;
}

export function restoreDefinition(id: string): void {
	editorSession.setDefinitions(
		projectDefinitions().map(({ removed, ...entry }) =>
			entry.id === id || !removed ? entry : { ...entry, removed }
		)
	);
}

/**
 * Brings definitions from another project, a file or the library into this
 * one. Returns the references that changed because the name was taken here by
 * different content.
 */
export async function mergeDefinitions(
	incoming: readonly CustomDefinition[]
): Promise<
	{ ok: true; references: Map<string, string> } | { ok: false; problems: DefinitionProblem[] }
> {
	const references = new Map<string, string>();
	const families = new Map<string, string>();
	const added: CustomDefinition[] = [];
	for (const definition of incoming) {
		const same = definitionByReference(definitionReference(definition));
		if (same && sameContent(same, definition)) {
			if (same.removed) restoreDefinition(same.id);
			references.set(definitionReference(definition), definitionReference(definition));
			continue;
		}
		if (!families.has(definition.id)) {
			const taken = projectDefinitions().some(({ id }) => id === definition.id);
			families.set(definition.id, taken ? newFamilyId(definition.name) : definition.id);
		}
		const { removed: _removed, sound, ...rest } = definition;
		const saved = await admitDefinition({
			...rest,
			id: families.get(definition.id)!,
			// The sound file belongs to the project it came from unless it was brought along.
			...(sound && mediaPool.get(sound.mediaId) && { sound })
		});
		if (!saved.ok) return saved;
		added.push(saved.definition);
		references.set(definitionReference(definition), saved.reference);
	}
	const problems = added.length > 0 ? append(added) : [];
	return problems.length > 0 ? { ok: false, problems } : { ok: true, references };
}

function sameContent(left: CustomDefinition, right: CustomDefinition): boolean {
	const content = ({ removed: _removed, createdAt: _createdAt, ...rest }: CustomDefinition) =>
		JSON.stringify(rest);
	return content(left) === content(right);
}

/** Moves clips of the open sequence from older versions to the newest. One undo step. */
export function updateClipsToNewest(id: string): number {
	const newest = yourDefinitions().find((entry) => entry.id === id);
	if (!newest) return 0;
	const next = new Map(
		projectDefinitions()
			.filter((entry) => entry.id === id && entry.version < newest.version)
			.map((entry) => [definitionReference(entry), definitionReference(newest)])
	);
	const items = timelineStore.items.flatMap((item) => {
		if (isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) return [];
		const updated = itemWithReferences(item, next);
		return updated === item
			? []
			: [
					{
						id: item.id,
						patch: { effects: updated.effects, keyframes: updated.keyframes }
					}
				];
	});
	const transitions = transitionsStore.list.map((entry) => transitionWithReferences(entry, next));
	const moved = transitions.filter((entry, at) => entry !== transitionsStore.list[at]).length;
	if (items.length + moved === 0) return 0;
	execute('UPDATE_CUSTOM_DEFINITION', () => {
		if (items.length > 0) timelineStore._updateItems(items);
		if (moved > 0) transitionsStore.setAll(transitions);
	});
	return items.length + moved;
}
