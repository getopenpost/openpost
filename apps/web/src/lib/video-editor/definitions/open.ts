/* Reads the definitions of a project that opens and makes them ready in the background. */
import type { Project } from '../project/types';
import { prepareDefinitions } from './runtime';
import { readDefinitions } from './schema';
import { currentDefinitions, definitionReference, type CustomDefinition } from './types';
import { projectReferences } from './usage';

/** Keeps every version in use and the newest of each family; older ones go here, not while undo needs them. */
export function openDefinitions(project: Project): CustomDefinition[] {
	const known = readDefinitions(project.definitions);
	const used = projectReferences(project);
	const current = new Set(currentDefinitions(known));
	const kept = known.filter(
		(definition) => current.has(definition) || used.has(definitionReference(definition))
	);
	void prepareDefinitions(kept);
	return kept;
}
