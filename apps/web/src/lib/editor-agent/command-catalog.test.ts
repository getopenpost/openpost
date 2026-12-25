/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Dynamically imported command modules are untyped record namespaces. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { imageActions } from '#lib/image-editor/actions/registry.ts';
import { EditorCommandRegistry } from '#lib/video-editor/commands/registry.ts';
import { agentCommandEntriesFor, commandIsExclusive } from './command-catalog';
import { buildMcpImageCommandCatalog, loadRegisteredEditorCommands } from './registered-commands';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(testDir, '../../..');
const editorPagePath = path.join(webRoot, 'src/routes/video-editor/[id]/+page.svelte');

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
	let commands: Awaited<ReturnType<typeof loadAllRegisteredCommands>>;
	// Loading every command module can take longer than one test on a busy computer.
	beforeAll(async () => {
		commands = await loadAllRegisteredCommands();
	}, 60_000);

	it('gives every agent-exposed command a unique, concise description under 300 characters', () => {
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

	it('matches commands by search keywords through agentCommandEntries', () => {
		const registry = new EditorCommandRegistry();
		registry.register(commands);

		const idsFor = (query: string) => agentCommandEntriesFor(registry, query).map((e) => e.id);
		expect(idsFor('slice')).toContain('clip.split');
		expect(idsFor('slow motion')).toContain('clip.speed');
		expect(idsFor('subtitles')).toContain('captions.enable');
		expect(idsFor('louder')).toContain('audio.gain');
		expect(idsFor('fade')).toContain('clip.fades');
	});

	it('hides duplicate commands with replacements, enforces exclusivity, and registers all 11 content actions', () => {
		const registry = new EditorCommandRegistry();
		registry.register(commands);

		const hiddenReplacements = {
			'clip.toggleDisabled': 'clip.setEnabled',
			'clip.cleanVoice': 'audio.enhanceVoice',
			'clip.removeNoise': 'audio.noiseReduction',
			'transition.addCrossfade': 'transition.apply',
			'clip.trimToPlayhead': 'clip.trim'
		};
		for (const [hiddenId, replacement] of Object.entries(hiddenReplacements)) {
			expect(registry.agentCommand(hiddenId)).toBeUndefined();
			const registered = registry.get(hiddenId);
			expect(registered).toBeDefined();
			expect(registered?.agent).toBe(false);
			expect(registered?.agentReplacement).toBe(replacement);
			expect(registry.agentCommand(replacement)).toBeDefined();
		}

		expect(commandIsExclusive(registry.agentCommand('sequence.returnToParent')!)).toBe(true);
		expect(commandIsExclusive(registry.agentCommand('speech.copyText')!)).toBe(false);

		const newlyRegistered = [
			'media.insert',
			'text.add',
			'text.set',
			'text.style',
			'shape.add',
			'background.add',
			'captions.import_srt',
			'caption.set',
			'effect.add',
			'effect.set',
			'effect.remove'
		];
		for (const id of newlyRegistered) {
			expect(registry.agentCommand(id)).toBeDefined();
		}
	});
});

describe('Image Editor agent command catalog', () => {
	it('gives every Image Editor command a unique, concise description under 300 characters', () => {
		const entries = buildMcpImageCommandCatalog(imageActions);
		expect(entries.length).toBeGreaterThanOrEqual(50);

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

	it('includes natural search keywords on Image Editor commands', () => {
		const entries = buildMcpImageCommandCatalog(imageActions);
		const idsFor = (query: string) => {
			const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
			return entries
				.filter((entry) => {
					const text =
						`${entry.id} ${entry.label} ${entry.description ?? ''} ${entry.keywords.join(' ')}`.toLocaleLowerCase();
					return words.every((word) => text.includes(word));
				})
				.map((entry) => entry.id);
		};

		expect(idsFor('remove background')).toContain('background.remove');
		expect(idsFor('cut out')).toContain('background.remove');
		expect(idsFor('make it bigger')).toContain('layer.transform');
		expect(idsFor('bold')).toContain('text.style');
	});
});
