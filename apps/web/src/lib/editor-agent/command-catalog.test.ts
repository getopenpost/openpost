/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Dynamically imported command modules are untyped record namespaces. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EditorCommandRegistry } from '#lib/video-editor/commands/registry.ts';
import { agentCommandEntriesFor } from './command-catalog';
import {
	buildMcpVideoCommandCatalog,
	loadRegisteredEditorCommands,
	serializeMcpVideoCommandCatalog
} from './registered-commands';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '../../..');
const repoRoot = path.resolve(webRoot, '../..');
const editorPagePath = path.join(webRoot, 'src/routes/video-editor/[id]/+page.svelte');
const generatedCatalogPath = path.join(
	repoRoot,
	'apps/server/internal/api/handlers/mcp_video_commands.json'
);

const MAX_DESCRIPTION_LENGTH = 299;

async function loadAllRegisteredCommands() {
	const pageSource = await readFile(editorPagePath, 'utf8');
	return loadRegisteredEditorCommands(pageSource, async (specifier) => {
		let resolved = specifier;
		if (specifier.startsWith('#lib/')) {
			resolved = path.join(webRoot, 'src/lib', specifier.slice('#lib/'.length));
		} else if (specifier.startsWith('$lib/')) {
			resolved = path.join(webRoot, 'src/lib', specifier.slice('$lib/'.length));
		} else if (specifier.startsWith('.')) {
			resolved = path.resolve(path.dirname(editorPagePath), specifier);
		}
		// SAFETY: dynamic ES module imports resolve to string-keyed export namespaces.
		return (await import(/* @vite-ignore */ resolved)) as Record<string, unknown>;
	});
}

describe('Video Editor agent command catalog', () => {
	it('gives every agent-exposed command a unique, concise description under 300 characters', async () => {
		const commands = await loadAllRegisteredCommands();
		const registry = new EditorCommandRegistry();
		registry.register(commands);
		const entries = agentCommandEntriesFor(registry);

		expect(entries.length).toBeGreaterThan(100);

		const seenIds = new Set<string>();
		const duplicateIds: string[] = [];
		for (const command of commands) {
			if (!command.args || command.agent === false) continue;
			if (seenIds.has(command.id)) duplicateIds.push(command.id);
			seenIds.add(command.id);
		}
		expect(duplicateIds).toEqual([]);

		const missing: string[] = [];
		const tooLong: Array<{ id: string; length: number }> = [];
		const seenDescriptions = new Map<string, string>();
		const duplicateDescriptions: Array<{ first: string; second: string }> = [];

		for (const entry of entries) {
			const desc = entry.description?.trim() ?? '';
			if (!desc) {
				missing.push(entry.id);
				continue;
			}
			if (entry.description && entry.description.length > MAX_DESCRIPTION_LENGTH) {
				tooLong.push({ id: entry.id, length: entry.description.length });
			}
			const normalized = desc.toLocaleLowerCase();
			const existing = seenDescriptions.get(normalized);
			if (existing) {
				duplicateDescriptions.push({ first: existing, second: entry.id });
			} else {
				seenDescriptions.set(normalized, entry.id);
			}
		}

		expect(missing).toEqual([]);
		expect(tooLong).toEqual([]);
		expect(duplicateDescriptions).toEqual([]);
	});

	it('matches commands by search keywords through agentCommandEntries', async () => {
		const commands = await loadAllRegisteredCommands();
		const registry = new EditorCommandRegistry();
		registry.register(commands);

		const idsFor = (query: string) => agentCommandEntriesFor(registry, query).map((e) => e.id);
		expect(idsFor('slice')).toContain('clip.split');
		expect(idsFor('slow motion')).toContain('clip.speed');
		expect(idsFor('subtitles')).toContain('captions.enable');
		expect(idsFor('louder')).toContain('audio.gain');
		expect(idsFor('fade')).toContain('clip.fades');
	});

	it('matches the embedded Go mcp_video_commands.json file', async () => {
		const commands = await loadAllRegisteredCommands();
		const expected = serializeMcpVideoCommandCatalog(buildMcpVideoCommandCatalog(commands));
		const actual = await readFile(generatedCatalogPath, 'utf8');
		expect(actual).toBe(expected);
	});
});
