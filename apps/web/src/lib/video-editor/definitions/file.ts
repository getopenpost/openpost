/* Definitions as files people can share, and as part of saved library items. */
import { m } from '#lib/paraglide/messages.js';
import type { CustomDefinition, DefinitionProblem } from './types';
import { readDefinition } from './schema';
import { mergeDefinitions } from './store.svelte';

const FORMAT = 'openpost-transition-or-effect';
const DEFINITION_FILE_EXTENSION = '.openpost-effect.json';
const MAX_FILE_BYTES = 8_000_000;

/** The sound stays behind: it is a media file of this project, not part of the definition. */
export function portableDefinition(definition: CustomDefinition): CustomDefinition {
	const { sound: _sound, removed: _removed, ...rest } = structuredClone(definition);
	return rest;
}

export function definitionFile(definition: CustomDefinition): File {
	const name = definition.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'definition';
	return new File(
		[
			JSON.stringify({
				format: FORMAT,
				version: 1,
				definitions: [portableDefinition(definition)]
			})
		],
		`${name}${DEFINITION_FILE_EXTENSION}`,
		{ type: 'application/json' }
	);
}

async function readDefinitionFile(
	file: File
): Promise<
	{ ok: true; definitions: CustomDefinition[] } | { ok: false; problems: DefinitionProblem[] }
> {
	const unreadable = {
		ok: false as const,
		problems: [{ message: m.video_editor_definition_file_unreadable() }]
	};
	if (file.size > MAX_FILE_BYTES) return unreadable;
	let value: { format?: unknown; definitions?: unknown };
	try {
		value = JSON.parse(await file.text());
	} catch {
		return unreadable;
	}
	if (value?.format !== FORMAT || !Array.isArray(value.definitions)) return unreadable;
	const definitions: CustomDefinition[] = [];
	for (const entry of value.definitions.slice(0, 50)) {
		const reading = readDefinition(entry);
		if (!reading.ok) return reading;
		definitions.push(reading.definition);
	}
	return definitions.length > 0 ? { ok: true, definitions } : unreadable;
}

export async function importDefinitionFile(file: File) {
	const reading = await readDefinitionFile(file);
	return reading.ok
		? {
				...(await mergeDefinitions(reading.definitions)),
				definitions: reading.definitions
			}
		: { ...reading, definitions: [] };
}
