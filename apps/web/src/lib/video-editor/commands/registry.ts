/* oxlint-disable anti-slop/no-unknown-parameters -- Menu and agent arguments arrive unparsed; each command's zod schema parses them here before `run`. */
/*
 * One command registry and one keyboard dispatcher for the Video Editor.
 * Menus, toolbar buttons, shortcuts and the agent executor invoke the same
 * command objects; components contribute surface commands while mounted.
 */
import {
	editorShortcutTargetIsDisabled,
	eventMatchesShortcut,
	type EditorShortcutBindingMap
} from '@openpost/editor-shared/settings';
import { keyboardShortcuts } from '../settings/keyboard-shortcuts.svelte';
import type {
	EditorCommand,
	EditorCommandContext,
	EditorCommandFailure,
	EditorCommandResult,
	EditorCommandSurface
} from './types';

// The registry stores heterogeneous commands; arguments are validated by each
// command's own schema before `run` sees them.
// oxlint-disable-next-line typescript/no-explicit-any -- heterogeneous command storage
type AnyEditorCommand = EditorCommand<any, EditorCommandResult>;

interface Registration {
	command: AnyEditorCommand;
	surface?: EditorCommandSurface;
}

export type EditorCommandPresenter = (
	command: AnyEditorCommand,
	result: EditorCommandResult,
	ctx: EditorCommandContext
) => void;

const TEXT_ENTRY_SELECTOR =
	'input, textarea, select, [contenteditable="true"], [data-editor-shortcuts-disabled]';

function isTextEntry(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	if (target instanceof HTMLElement && target.isContentEditable) return true;
	return target.closest(TEXT_ENTRY_SELECTOR) !== null;
}

function targetAllows(
	command: AnyEditorCommand,
	event: KeyboardEvent,
	pointerFocus: boolean
): boolean {
	switch (command.target ?? 'editor') {
		case 'any':
			return true;
		case 'text':
			return !isTextEntry(event.target);
		default:
			return !editorShortcutTargetIsDisabled(event.target, event, {
				allowControls: command.allowControls === true,
				pointerFocus
			});
	}
}

// Keys that move focus or leave an overlay hand focus back to the keyboard.
const KEYBOARD_FOCUS_KEYS = new Set(['Tab', 'F6']);

function matchedBinding(
	command: AnyEditorCommand,
	event: KeyboardEvent,
	bindings: EditorShortcutBindingMap
): Pick<EditorCommandContext, 'shortcut' | 'key'> | null {
	const shortcut = command.shortcuts?.find((id) => eventMatchesShortcut(event, bindings[id]));
	if (shortcut) return { shortcut };
	const key = command.keys?.find((binding) => eventMatchesShortcut(event, binding));
	return key ? { key } : null;
}

/** Resolves the arguments for an invocation, or the validation failure. */
function parseArgs<A>(
	command: EditorCommand<A, EditorCommandResult>,
	args: unknown
): { ok: true; value: A } | { ok: false; message: string } {
	if (!command.args) {
		// SAFETY: commands without a schema take no arguments, so the empty record is their whole input.
		return { ok: true, value: (args ?? {}) as A };
	}
	const parsed = command.args.safeParse(args ?? {});
	if (parsed.success) return { ok: true, value: parsed.data };
	const issue = parsed.error.issues[0];
	const path = issue?.path.join('.') ?? '';
	return {
		ok: false,
		message: path ? `${path}: ${issue?.message}` : (issue?.message ?? '')
	};
}

/**
 * Checks `enabled` and runs a command with validated arguments. Synchronous
 * commands return their result directly, so atomic agent batches can run them.
 */
export function invokeEditorCommand<A, Res extends EditorCommandResult>(
	command: EditorCommand<A, Res>,
	args: unknown,
	ctx: EditorCommandContext
): Res | EditorCommandFailure | Promise<Res | EditorCommandFailure> {
	const parsed = parseArgs(command, args);
	if (!parsed.ok) return { ok: false, code: 'invalid_arguments', message: parsed.message };
	const enabled = command.enabled?.(ctx, parsed.value) ?? true;
	if (enabled !== true) return { ok: false, code: 'disabled', message: enabled, silent: true };
	return command.run(ctx, parsed.value);
}

export class EditorCommandRegistry {
	#registrations: Registration[] = [];
	#presenter: EditorCommandPresenter | null = null;
	#listening = false;
	// Whether the focused control was last focused by a pointer click. Such a
	// control shows no focus ring, so Space and Enter go to the editor.
	#pointerFocus = false;
	readonly #bindings: () => EditorShortcutBindingMap;
	readonly #onCapture = (event: KeyboardEvent) =>
		this.dispatchKeydown(event, 'capture', this.#bindings());
	readonly #onBubble = (event: KeyboardEvent) =>
		this.dispatchKeydown(event, 'bubble', this.#bindings());
	readonly #onPointerDown = () => {
		this.#pointerFocus = true;
	};

	constructor(bindings: () => EditorShortcutBindingMap = () => keyboardShortcuts.bindings) {
		this.#bindings = bindings;
	}

	/**
	 * Adds commands, optionally owned by a surface, until the returned cleanup
	 * runs. The registry listens for keys on the window while any command is
	 * registered, so it is the editor's only keyboard dispatcher.
	 */
	register(
		commands: readonly AnyEditorCommand[],
		options: { surface?: EditorCommandSurface } = {}
	): () => void {
		const added: Registration[] = commands.map((command) => ({
			command,
			surface: options.surface
		}));
		this.#registrations = [...this.#registrations, ...added];
		this.#listen(true);
		return () => {
			this.#registrations = this.#registrations.filter((entry) => !added.includes(entry));
			if (this.#registrations.length === 0) this.#listen(false);
		};
	}

	#listen(on: boolean): void {
		const target = globalThis.window;
		if (!target || this.#listening === on) return;
		this.#listening = on;
		if (on) {
			target.addEventListener('pointerdown', this.#onPointerDown, true);
			target.addEventListener('keydown', this.#onCapture, true);
			target.addEventListener('keydown', this.#onBubble);
		} else {
			target.removeEventListener('pointerdown', this.#onPointerDown, true);
			target.removeEventListener('keydown', this.#onCapture, true);
			target.removeEventListener('keydown', this.#onBubble);
		}
	}

	/** Sets how UI invocations report results (toasts, sounds, autosave). */
	setPresenter(presenter: EditorCommandPresenter | null): void {
		this.#presenter = presenter;
	}

	get(id: string): AnyEditorCommand | undefined {
		return this.#registrations.find((entry) => entry.command.id === id)?.command;
	}

	/**
	 * Commands agents can run, one per id in registration order: ambient
	 * commands with an argument schema that do not opt out. Surface commands
	 * act on whatever is focused and schema-less commands are keyboard
	 * gestures, so neither qualifies. Commands registered later (other panels,
	 * new features) appear here without any agent-side change.
	 */
	agentCommands(): AnyEditorCommand[] {
		const seen = new Set<string>();
		const commands: AnyEditorCommand[] = [];
		for (const { command, surface } of this.#registrations) {
			if (surface || seen.has(command.id)) continue;
			seen.add(command.id);
			if (command.args && command.agent !== false) commands.push(command);
		}
		return commands;
	}

	/**
	 * Ambient commands (no owning surface), one per id in registration order.
	 * The command palette lists these; surface commands act on whatever is focused.
	 */
	ambientCommands(): AnyEditorCommand[] {
		const seen = new Set<string>();
		return this.#registrations.flatMap(({ command, surface }) => {
			if (surface || seen.has(command.id)) return [];
			seen.add(command.id);
			return [command];
		});
	}

	agentCommand(id: string): AnyEditorCommand | undefined {
		return this.agentCommands().find((command) => command.id === id);
	}

	/** Runs a command from a menu or button and presents its result. */
	async invoke(id: string, args: unknown = {}): Promise<EditorCommandResult> {
		const command = this.get(id);
		if (!command) return { ok: false, code: 'unknown_command', message: id, silent: true };
		const ctx: EditorCommandContext = { source: 'menu' };
		const result = await invokeEditorCommand(command, args, ctx);
		this.#presenter?.(command, result, ctx);
		return result;
	}

	/**
	 * Runs the first matching, enabled command for a keydown. Commands of an
	 * active surface win over ambient commands; within a group, registration
	 * order decides. Returns whether the event was consumed.
	 */
	dispatchKeydown(
		event: KeyboardEvent,
		phase: 'capture' | 'bubble',
		bindings: EditorShortcutBindingMap
	): boolean {
		if (phase === 'capture' && KEYBOARD_FOCUS_KEYS.has(event.key)) this.#pointerFocus = false;
		if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
		return this.#runShortcut(event, phase, bindings);
	}

	#runShortcut(
		event: KeyboardEvent,
		phase: 'capture' | 'bubble',
		bindings: EditorShortcutBindingMap
	): boolean {
		const pointerFocus = this.#pointerFocus;
		const surfaceActive = new Map<EditorCommandSurface, boolean>();
		const active = (surface: EditorCommandSurface): boolean => {
			let value = surfaceActive.get(surface);
			if (value === undefined) {
				value = surface.isActive(event);
				surfaceActive.set(surface, value);
			}
			return value;
		};
		const candidates = this.#registrations.filter(
			(entry) => (entry.command.phase ?? 'bubble') === phase
		);
		const ordered = [
			...candidates.filter((entry) => entry.surface),
			...candidates.filter((entry) => !entry.surface)
		];
		for (const { command, surface } of ordered) {
			if (event.repeat && command.repeat !== true) continue;
			const binding = matchedBinding(command, event, bindings);
			if (!binding) continue;
			if (!targetAllows(command, event, pointerFocus)) continue;
			if (surface && !active(surface)) continue;
			const ctx: EditorCommandContext = { source: 'keyboard', event, ...binding };
			const parsed = parseArgs(command, {});
			if (!parsed.ok || (command.enabled?.(ctx, parsed.value) ?? true) !== true) continue;
			// Capture-phase commands keep the key from focused element handlers.
			event.preventDefault();
			event.stopPropagation();
			Promise.resolve(command.run(ctx, parsed.value)).then(
				(result) => this.#presenter?.(command, result, ctx),
				(error: unknown) => console.error(`Editor command ${command.id} failed`, error)
			);
			return true;
		}
		return false;
	}
}

export const editorCommands = new EditorCommandRegistry();
