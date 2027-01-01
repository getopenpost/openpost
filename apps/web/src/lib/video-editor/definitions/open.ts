/* Reads the definitions of a project that opens and makes the valid ones ready in the background. */
import type { Project } from '../project/types';
import { clearRegisteredDefinitions, prepareDefinitions } from './runtime';
import { readDefinition, type CheckedDefinition } from './schema';
import { definitionStatus } from './status.svelte';
import { currentDefinitions, definitionReference, type CustomDefinition } from './types';
import { projectReferences } from './usage';

/**
 * Clears earlier registrations, registers only checked definitions in use or
 * newest per family, records refusals for the rest, and returns every saved
 * definition untouched so saving never drops a user's work.
 */
export function openDefinitions(project: Project): CustomDefinition[] {
	clearRegisteredDefinitions();
	const saved = Array.isArray(project.definitions) ? [...project.definitions] : [];
	if (saved.length === 0) return saved;
	const used = projectReferences(project);
	const current = new Set(currentDefinitions(saved));
	const checked: CheckedDefinition[] = [];
	for (const entry of saved) {
		const active = current.has(entry) || used.has(definitionReference(entry));
		if (!active) continue;
		const reading = readDefinition(entry);
		if (reading.ok) checked.push(reading.definition);
		else definitionStatus.refuse(definitionReference(entry), entry.name, reading.problems);
	}
	void prepareDefinitions(checked);
	return saved;
}
