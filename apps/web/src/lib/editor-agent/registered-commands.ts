/* oxlint-disable anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- Dynamically loaded command modules expose heterogeneous command values and factory functions. */
/*
 * Discovers every ambient Video Editor command registered by the editor route
 * (`apps/web/src/routes/video-editor/[id]/+page.svelte`) and projects them to
 * the compact JSON catalog embedded into the Go MCP server. Because discovery
 * parses the route's live `editorCommands.register(...)` calls, commands added
 * in new files or branches appear automatically without maintaining a second list.
 */
import { EditorCommandRegistry } from '#lib/video-editor/commands/registry.ts';
import type { EditorCommand, EditorCommandResult } from '#lib/video-editor/commands/types.ts';
import type { ImageAction } from '#lib/image-editor/actions/types.ts';
import { agentArgumentSchema } from './argument-schema';
import { agentCommandEntriesFor, type AgentCommandEntry } from './command-catalog';

// oxlint-disable-next-line typescript/no-explicit-any -- heterogeneous command storage
type AnyEditorCommand = EditorCommand<any, EditorCommandResult>;

export interface McpVideoCommandCatalogEntry {
	id: string;
	label: string;
	description: string | null;
	keywords: string[];
	exclusive: boolean;
	args_schema: AgentCommandEntry['args_schema'];
}

interface ImportBinding {
	specifier: string;
	exportName: string;
}

/** Strips JS comments while keeping string literals intact. */
function stripComments(source: string): string {
	let out = '';
	let quote: '"' | "'" | '`' | null = null;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i]!;
		const next = source[i + 1];
		if (quote) {
			out += ch;
			if (ch === '\\' && next !== undefined) {
				out += next;
				i++;
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			quote = ch;
			out += ch;
			continue;
		}
		if (ch === '/' && next === '/') {
			while (i < source.length && source[i] !== '\n') i++;
			out += '\n';
			continue;
		}
		if (ch === '/' && next === '*') {
			i += 2;
			while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
			i++;
			out += ' ';
			continue;
		}
		out += ch;
	}
	return out;
}

/** Extracts the `<script>` block from a Svelte component, or returns raw TS/JS as-is. */
function extractScript(source: string): string {
	const match = /<script\b[^>]*>([\s\S]*?)<\/script>/u.exec(source);
	return match ? match[1]! : source;
}

/** Parses static ES import bindings in a script. */
function parseImports(script: string): Map<string, ImportBinding> {
	const bindings = new Map<string, ImportBinding>();
	const cleaned = stripComments(script);
	const importPattern = /\bimport\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\2/gu;
	for (const match of cleaned.matchAll(importPattern)) {
		const clause = match[1]!.trim();
		const specifier = match[3]!;
		if (clause.startsWith('type ')) continue;
		const namedMatch = /\{([\s\S]*?)\}/u.exec(clause);
		if (namedMatch) {
			for (const rawPart of namedMatch[1]!.split(',')) {
				const part = rawPart.trim();
				if (!part || part.startsWith('type ')) continue;
				const [exported, local] = part.split(/\s+as\s+/u).map((s) => s.trim());
				if (exported) {
					bindings.set(local || exported, { specifier, exportName: exported });
				}
			}
		}
		const nsMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/u.exec(clause);
		if (nsMatch) {
			bindings.set(nsMatch[1]!, { specifier, exportName: '*' });
		}
		const defaultPart = clause
			.replace(/\{[\s\S]*?\}/u, '')
			.replace(/\*\s+as\s+[A-Za-z_$][\w$]*/u, '')
			.replace(/,/gu, '')
			.trim();
		if (/^[A-Za-z_$][\w$]*$/u.test(defaultPart)) {
			bindings.set(defaultPart, { specifier, exportName: 'default' });
		}
	}
	return bindings;
}

/** Splits a comma-separated list at nesting depth 0. */
function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let current = '';
	let depth = 0;
	let quote: '"' | "'" | '`' | null = null;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote) {
			current += ch;
			if (ch === '\\' && i + 1 < text.length) {
				current += text[++i]!;
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === '(' || ch === '[' || ch === '{') depth++;
		else if (ch === ')' || ch === ']' || ch === '}') depth--;
		if (ch === ',' && depth === 0) {
			if (current.trim()) parts.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	if (current.trim()) parts.push(current.trim());
	return parts;
}

/** Finds every ambient `editorCommands.register(...)` first-argument expression. */
function findAmbientRegisterExpressions(script: string): string[] {
	const cleaned = stripComments(script);
	const expressions: string[] = [];
	const pattern = /\beditorCommands\.register\s*\(/gu;
	for (const match of cleaned.matchAll(pattern)) {
		const openIdx = match.index + match[0].length - 1;
		let depth = 0;
		let quote: '"' | "'" | '`' | null = null;
		let closeIdx = -1;
		for (let i = openIdx; i < cleaned.length; i++) {
			const ch = cleaned[i]!;
			if (quote) {
				if (ch === '\\') i++;
				else if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch;
				continue;
			}
			if (ch === '(' || ch === '[' || ch === '{') depth++;
			else if (ch === ')' || ch === ']' || ch === '}') {
				depth--;
				if (depth === 0) {
					closeIdx = i;
					break;
				}
			}
		}
		if (closeIdx < 0) continue;
		const argsText = cleaned.slice(openIdx + 1, closeIdx);
		const callArgs = splitTopLevel(argsText);
		if (callArgs.length === 0) continue;
		if (callArgs[1] && /\bsurface\b/u.test(callArgs[1])) continue;
		expressions.push(callArgs[0]!);
	}
	return expressions;
}

type FactoryStub = (...args: never[]) => FactoryStub;

/** Recursive no-op stub passed to command factories such as `createShellCommands(shell)`. */
function createFactoryStub(): FactoryStub {
	const fn: FactoryStub = () => stub;
	const stub: FactoryStub = new Proxy(fn, {
		get: (_target, prop) => {
			if (prop === Symbol.toPrimitive) return () => '';
			if (prop === 'then') return undefined;
			return stub;
		}
	});
	return stub;
}

function isCommand(value: unknown): value is AnyEditorCommand {
	return (
		typeof value === 'object' &&
		value !== null &&
		'id' in value &&
		typeof value.id === 'string' &&
		'run' in value &&
		typeof value.run === 'function'
	);
}

/**
 * Loads every ambient command registered in `pageSource` using `loadModule`.
 */
export async function loadRegisteredEditorCommands(
	pageSource: string,
	loadModule: (specifier: string) => Promise<Record<string, unknown>>
): Promise<AnyEditorCommand[]> {
	const script = extractScript(pageSource);
	const bindings = parseImports(script);
	const registerExpressions = findAmbientRegisterExpressions(script);
	if (registerExpressions.length === 0) {
		throw new Error('No ambient editorCommands.register(...) call found in editor route');
	}

	const moduleCache = new Map<string, Record<string, unknown>>();
	const getModule = async (specifier: string) => {
		let loaded = moduleCache.get(specifier);
		if (!loaded) {
			loaded = await loadModule(specifier);
			moduleCache.set(specifier, loaded);
		}
		return loaded;
	};

	const resolveItem = async (rawExpr: string): Promise<AnyEditorCommand[]> => {
		const trimmed = rawExpr.trim();
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			const nested = splitTopLevel(trimmed.slice(1, -1));
			const collected: AnyEditorCommand[] = [];
			for (const entry of nested) {
				collected.push(...(await resolveItem(entry)));
			}
			return collected;
		}
		const expr = trimmed.startsWith('...') ? trimmed.slice(3).trim() : trimmed;
		const callMatch = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?\s*\(([\s\S]*)\)$/u.exec(expr);
		const identMatch = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?$/u.exec(expr);
		const match = callMatch ?? identMatch;
		if (!match) {
			throw new Error(`Unsupported expression in editorCommands.register: ${rawExpr}`);
		}
		const rootName = match[1]!;
		const memberName = match[2];
		const binding = bindings.get(rootName);
		if (!binding) {
			throw new Error(`Unresolved command binding "${rootName}" in editorCommands.register`);
		}
		const mod = await getModule(binding.specifier);
		let value: unknown = binding.exportName === '*' ? mod : mod[binding.exportName];
		if (memberName) {
			// SAFETY: narrowed to a non-null object namespace before reading its named member.
			value =
				typeof value === 'object' && value !== null
					? (value as Record<string, unknown>)[memberName]
					: undefined;
		}
		if (callMatch) {
			if (typeof value !== 'function') {
				throw new Error(`Command factory "${expr}" is not a function`);
			}
			const argCount = splitTopLevel(callMatch[3]!).length;
			const stubArgs = Array.from({ length: Math.max(1, argCount) }, () => createFactoryStub());
			// SAFETY: typeof value === 'function' guarantees value is callable with stub arguments.
			value = (value as (...args: FactoryStub[]) => unknown)(...stubArgs);
		}
		if (Array.isArray(value)) {
			const commands = value.filter(isCommand);
			if (commands.length !== value.length) {
				throw new Error(`Non-command item returned by ${expr}`);
			}
			return commands;
		}
		if (isCommand(value)) return [value];
		throw new Error(`Resolved "${expr}" is neither an EditorCommand nor an array of commands`);
	};

	const all: AnyEditorCommand[] = [];
	for (const expr of registerExpressions) {
		all.push(...(await resolveItem(expr)));
	}
	return all;
}

/**
 * Projects every agent-exposed command in `commands` to the sorted, compact
 * catalog embedded by the Go MCP server.
 */
export function buildMcpVideoCommandCatalog(
	commands: readonly AnyEditorCommand[]
): McpVideoCommandCatalogEntry[] {
	const registry = new EditorCommandRegistry();
	registry.register(commands);
	return agentCommandEntriesFor(registry)
		.map((entry): McpVideoCommandCatalogEntry => ({
			id: entry.id,
			label: entry.label,
			description: entry.description,
			keywords: entry.keywords,
			exclusive: entry.exclusive,
			args_schema: entry.args_schema
		}))
		.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function imageActionLabel(id: string): string {
	const [group, ...rest] = id.split('.');
	const verb = rest.join(' ').replaceAll('_', ' ').trim();
	const head = group ? group[0]!.toUpperCase() + group.slice(1) : id;
	return verb ? `${head}: ${verb}` : head;
}

/**
 * Projects every Image Editor action to the sorted, compact catalog embedded
 * by the Go MCP server.
 */
export function buildMcpImageCommandCatalog(
	actions: readonly ImageAction[]
): McpVideoCommandCatalogEntry[] {
	return actions
		.map((action): McpVideoCommandCatalogEntry => ({
			id: action.id,
			label: imageActionLabel(action.id),
			description: action.description,
			keywords: action.keywords ? [...action.keywords] : [],
			exclusive: false,
			args_schema: agentArgumentSchema(action.args)
		}))
		.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One command per line, so a changed command is a one-line diff and branches merge. */
export function serializeMcpVideoCommandCatalog(
	entries: readonly McpVideoCommandCatalogEntry[]
): string {
	return `[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`;
}
