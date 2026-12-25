/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- Agent arguments arrive as untrusted JSON; each command's zod schema parses them into its own argument type and this module reports the failing field. */
/*
 * The agent view of the editor command registry: every exposed command with
 * its id, label, JSON Schema arguments and current enablement, plus the one
 * entry point that validates agent arguments and runs a command. Commands
 * registered by any editor surface appear here without agent-side changes.
 */
import { z, type ZodType } from 'zod';
import { editorCommands, type EditorCommandRegistry } from '#lib/video-editor/commands/registry.ts';
import type {
	EditorCommand,
	EditorCommandContext,
	EditorCommandFailure,
	EditorCommandResult
} from '#lib/video-editor/commands/types.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import { keyframeSelectionStore } from '#lib/video-editor/timeline/stores/keyframe-selection-store.svelte.ts';
import { EditorAgentOperationError } from './browser-relay';

// oxlint-disable-next-line typescript/no-explicit-any -- heterogeneous command storage
type AgentCommand = EditorCommand<any, EditorCommandResult>;

const AGENT_CONTEXT: EditorCommandContext = { source: 'agent' };
const FEEDBACK_FIELDS = new Set(['ok', 'notice', 'tone', 'sound', 'changed']);

type ArgumentSchema = z.core.JSONSchema.BaseSchema;

/** JSON Schema for a command's arguments, without zod's safe-integer noise. */
function commandArgumentSchema(command: AgentCommand): ArgumentSchema {
	if (!command.args) return { type: 'object', properties: {}, additionalProperties: false };
	const schema = z.toJSONSchema(command.args, { io: 'input', unrepresentable: 'any' });
	// SAFETY: dropping keys from a JSON Schema document leaves a JSON Schema document.
	return JSON.parse(
		JSON.stringify(schema, (key, value) => {
			if (key === '$schema') return undefined;
			if (
				(key === 'maximum' && value === Number.MAX_SAFE_INTEGER) ||
				(key === 'minimum' && value === Number.MIN_SAFE_INTEGER)
			)
				return undefined;
			return value;
		})
	) as ArgumentSchema;
}

export interface AgentCommandEntry {
	id: string;
	label: string;
	scope: string;
	description: string | null;
	keywords: string[];
	/** Must be the only action of its batch (async or switches the sequence). */
	exclusive: boolean;
	args_schema: ArgumentSchema;
}

/**
 * Whether a command must run alone in an agent batch: it says so, or its
 * `run` is asynchronous, so it cannot join the batch's atomic history entry.
 */
export function commandIsExclusive(command: AgentCommand): boolean {
	return command.exclusive === true || command.run.constructor.name === 'AsyncFunction';
}

function entry(command: AgentCommand): AgentCommandEntry {
	return {
		id: command.id,
		label: command.label(),
		scope: command.scope,
		description: command.description ?? null,
		keywords: command.keywords ? [...command.keywords] : [],
		exclusive: commandIsExclusive(command),
		args_schema: commandArgumentSchema(command)
	};
}

export function agentCommandEntriesFor(
	registry: Pick<EditorCommandRegistry, 'agentCommands'>,
	query = ''
): AgentCommandEntry[] {
	const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
	return registry
		.agentCommands()
		.map(entry)
		.filter((candidate) => {
			const text =
				`${candidate.id} ${candidate.label} ${candidate.description ?? ''} ${candidate.keywords.join(' ')}`.toLocaleLowerCase();
			return words.every((word) => text.includes(word));
		});
}

export function agentCommandEntries(query = ''): AgentCommandEntry[] {
	return agentCommandEntriesFor(editorCommands, query);
}

/** The argument names of an object schema; null for other schemas. */
function argumentNames(schema: ZodType | undefined): string[] | null {
	return schema instanceof z.ZodObject ? Object.keys(schema.shape) : null;
}

function closest(id: string, candidates: readonly string[]): string[] {
	const [family] = id.split('.');
	const lower = id.toLocaleLowerCase();
	return candidates
		.filter(
			(candidate) =>
				candidate.startsWith(`${family}.`) ||
				candidate.toLocaleLowerCase().includes(lower) ||
				lower.includes(candidate.split('.').at(-1)!.toLocaleLowerCase())
		)
		.slice(0, 8);
}

export function agentCommand(id: string): AgentCommand {
	const command = editorCommands.agentCommand(id);
	if (command) return command;
	const known = editorCommands.agentCommands().map((candidate) => candidate.id);
	const suggestions = closest(id, known);
	throw new EditorAgentOperationError(
		'unknown_command',
		`Unknown command ${id}.${suggestions.length ? ` Did you mean ${suggestions.join(', ')}?` : ''} editor_reference with kind "command" lists every command.`
	);
}

/** Parses agent arguments strictly: an unknown key is an error naming the allowed keys. */
export function parseAgentCommandArgs(command: AgentCommand, raw: unknown, label: string): unknown {
	const args = raw ?? {};
	if (typeof args !== 'object' || Array.isArray(args))
		throw new EditorAgentOperationError('invalid_operation', `${label}.args must be an object`);
	const allowed = argumentNames(command.args);
	if (allowed) {
		const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
		if (unknown.length)
			throw new EditorAgentOperationError(
				'invalid_operation',
				`${label}.args.${unknown[0]} is not an argument of ${command.id}; allowed: ${allowed.join(', ') || 'none'}`
			);
	}
	if (!command.args) return args;
	const parsed = command.args.safeParse(args);
	if (parsed.success) return parsed.data;
	const issue = parsed.error.issues[0];
	const path = issue?.path.length ? `.${issue.path.join('.')}` : '';
	throw new EditorAgentOperationError(
		'invalid_operation',
		`${label}.args${path}: ${issue?.message ?? 'invalid'} (${command.id})`
	);
}

function failure(command: AgentCommand, result: EditorCommandFailure, label: string): never {
	const target = result.itemId ? ` (${result.itemId})` : '';
	const code =
		result.code === 'locked' ? 'locked' : result.code === 'missing' ? 'missing_target' : 'rejected';
	throw new EditorAgentOperationError(
		code,
		`${label} ${command.id} failed: ${result.code}${target}${result.message && result.message !== result.code ? `: ${result.message}` : ''}`
	);
}

/** The command's typed result without UI feedback fields. */
function agentResult(result: Extract<EditorCommandResult, { ok: true }>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(result).filter(([key]) => !FEEDBACK_FIELDS.has(key)));
}

/**
 * Runs a synchronous command with parsed arguments. The user's clip and
 * keyframe selections are hidden while it runs, so a command never falls back
 * to what the person happens to have selected: agents name their targets.
 */
export function runAgentCommandSync(
	command: AgentCommand,
	args: unknown,
	label: string
): Record<string, unknown> {
	const saved = {
		itemId: editorSelection.itemId,
		itemIds: editorSelection.itemIds,
		transitionId: editorSelection.transitionId
	};
	const savedKeyframes = keyframeSelectionStore.snapshotSelection();
	editorSelection.clear();
	keyframeSelectionStore.clear();
	let result: EditorCommandResult | Promise<EditorCommandResult>;
	try {
		const enabled = command.enabled?.(AGENT_CONTEXT, args) ?? true;
		if (enabled !== true)
			throw new EditorAgentOperationError('disabled', `${label} ${command.id}: ${enabled}`);
		result = command.run(AGENT_CONTEXT, args);
	} finally {
		editorSelection.itemId = saved.itemId;
		editorSelection.itemIds = saved.itemIds;
		editorSelection.transitionId = saved.transitionId;
		keyframeSelectionStore.restoreSelection(savedKeyframes);
	}
	if (result instanceof Promise)
		throw new EditorAgentOperationError(
			'invalid_operation',
			`${command.id} runs asynchronously; send it as the only action of a batch`
		);
	if (!result.ok) failure(command, result, label);
	return agentResult(result);
}

/** Runs an exclusive command (asynchronous or sequence-switching) on its own. */
export async function runAgentCommandAlone(
	command: AgentCommand,
	args: unknown,
	label: string
): Promise<Record<string, unknown>> {
	const enabled = command.enabled?.(AGENT_CONTEXT, args) ?? true;
	if (enabled !== true)
		throw new EditorAgentOperationError('disabled', `${label} ${command.id}: ${enabled}`);
	const result = await command.run(AGENT_CONTEXT, args);
	if (!result.ok) failure(command, result, label);
	return agentResult(result);
}
