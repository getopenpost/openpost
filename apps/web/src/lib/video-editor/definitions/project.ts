/* The definitions of the open project, read where nothing needs to be compiled. */
import { editorSession } from '../editor.svelte';
import {
	currentDefinitions,
	definitionReference,
	isDefinitionReference,
	type CustomDefinition
} from './types';

export function projectDefinitions(): readonly CustomDefinition[] {
	return editorSession.project?.definitions ?? [];
}

/** Newest first, the order the gallery shows. */
export function yourDefinitions(): CustomDefinition[] {
	return currentDefinitions(projectDefinitions()).toSorted((a, b) => b.createdAt - a.createdAt);
}

export function definitionByReference(reference: string): CustomDefinition | undefined {
	return projectDefinitions().find((entry) => definitionReference(entry) === reference);
}

/** The newest version when the clip uses an older one. */
export function newerDefinition(reference: string): CustomDefinition | undefined {
	const used = isDefinitionReference(reference) && definitionByReference(reference);
	if (!used) return undefined;
	return yourDefinitions().find(({ id, version }) => id === used.id && version > used.version);
}
