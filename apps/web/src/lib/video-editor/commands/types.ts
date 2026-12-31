import type { ZodType } from 'zod';
import type { EditorShortcutId } from '@openpost/editor-shared/settings';
import type { InterfaceSoundToken } from '#lib/stores/sound-preferences.svelte.ts';

/**
 * The editor surface a command acts on. Global commands follow the program
 * timeline and preview; surface scopes (source monitor, keyframes, transcript)
 * act on the surface that is focused or hovered when they are registered with
 * a surface.
 */
export type EditorCommandScope =
	| 'global'
	| 'timeline'
	| 'preview'
	| 'source'
	| 'keyframes'
	| 'transcript';

/** Arguments a menu or agent passes to a command; its schema parses them. */
export type EditorCommandArgumentValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly EditorCommandArgumentValue[]
	| EditorCommandArguments;
export interface EditorCommandArguments {
	readonly [name: string]: EditorCommandArgumentValue;
}

export type EditorCommandSource = 'keyboard' | 'menu' | 'agent';

export interface EditorCommandContext {
	source: EditorCommandSource;
	/** The keyboard event that matched, for keyboard invocations. */
	event?: KeyboardEvent;
	/** The rebindable shortcut that matched. */
	shortcut?: EditorShortcutId;
	/** The fixed key binding that matched. */
	key?: string;
}

export type EditorCommandTone = 'success' | 'info' | 'error';

/** Feedback the presenter applies after a UI invocation. Agents ignore it. */
export interface EditorCommandFeedback {
	notice?: string;
	tone?: EditorCommandTone;
	sound?: InterfaceSoundToken;
	/** The command authored a project change, so the session schedules autosave. */
	changed?: boolean;
	/** The notice offers Undo for the change the command just made. */
	undoable?: boolean;
	/** The step most people take next. The notice offers it in place of Undo, which has its keys. */
	next?: { commandId: string; label: string; args: EditorCommandArguments };
}

export type EditorCommandSuccess<T extends object = object> = {
	ok: true;
} & EditorCommandFeedback &
	T;

export interface EditorCommandFailure {
	ok: false;
	code: string;
	message: string;
	tone?: Exclude<EditorCommandTone, 'success'>;
	/** The failure is expected (cancelled, nothing to do) and needs no notice. */
	silent?: boolean;
	sound?: InterfaceSoundToken;
	/** The target the failure is about, when it concerns one item. */
	itemId?: string;
	/** Part of the work was done before the failure, so autosave still has to run. */
	changed?: boolean;
}

export type EditorCommandResult<T extends object = object> =
	| EditorCommandSuccess<T>
	| EditorCommandFailure;

/**
 * How the keyboard dispatcher treats the event target:
 * - `editor`: the shared editor rule (`editorShortcutTargetIsDisabled`): text
 *   entry, owned surfaces and open overlays keep every key, and a focused
 *   control keeps only its own keys (Enter and Space, arrows). `allowControls`
 *   lets project commands (save, undo, redo) through overlays and controls.
 * - `text`: only text entry wins; used by surfaces that own their keys.
 * - `any`: gesture cancels that apply wherever focus is.
 */
export type EditorCommandTargetPolicy = 'editor' | 'text' | 'any';

export interface EditorCommand<
	A = Record<string, never>,
	Res extends EditorCommandResult = EditorCommandResult
> {
	id: string;
	label: () => string;
	scope: EditorCommandScope;
	/** Rebindable shortcuts from the editor shortcut store. */
	shortcuts?: readonly EditorShortcutId[];
	/** Fixed key bindings that users cannot rebind, in shortcut binding syntax. */
	keys?: readonly string[];
	/** Capture-phase commands win over focused element handlers. */
	phase?: 'capture' | 'bubble';
	target?: EditorCommandTargetPolicy;
	allowControls?: boolean;
	/** Key repeat keeps running the command (nudges, word navigation, zoom). */
	repeat?: boolean;
	/** Validates arguments from menus and agents. Keyboard invocations pass `{}`. */
	args?: ZodType<A>;
	/** `true` when the command can run, otherwise a translated reason. */
	enabled?: (ctx: EditorCommandContext, args: A) => true | string;
	run: (ctx: EditorCommandContext, args: A) => Res | Promise<Res>;
	/**
	 * Whether agents (MCP `video_edit` and the Assistant) can run the command.
	 * Ambient commands with an `args` schema are exposed unless they set
	 * `false`; view, playback, dialog and file-picker commands opt out.
	 * Surface and schema-less (keyboard gesture) commands are never exposed.
	 */
	agent?: boolean;
	/** Replacement command id reported if an agent calls this hidden command. */
	agentReplacement?: string;
	/** One or two plain sentences for agents (under 300 characters): what it does, units, defaults and alternatives. */
	description?: string;
	/**
	 * Whether the command menu lists the command. By default it lists commands
	 * that run without arguments. `true` also lists one that only needs
	 * `itemId`, for the selected clip; `false` hides one that only makes sense
	 * with arguments, in its own place or to an agent.
	 */
	palette?: boolean;
	/** Extra search words people use that do not appear in the id, label or description. */
	keywords?: readonly string[];
	/**
	 * The command runs as a step of its own in an agent batch: it switches the
	 * active sequence, or `run` returns a Promise without being declared
	 * `async` (an `async run` counts as exclusive already). It records its own history.
	 */
	exclusive?: boolean;
	/**
	 * Loads what `run` reads synchronously (transcripts, audio analysis) before
	 * an agent batch starts. The batch passes the same parsed arguments to both.
	 */
	prepare?: (args: A) => Promise<void>;
}

/** A focused or hovered editor surface that owns the commands registered with it. */
export interface EditorCommandSurface {
	scope: EditorCommandScope;
	isActive: (event: KeyboardEvent) => boolean;
}

export function commandFailure(
	code: string,
	message: string,
	options: Pick<EditorCommandFailure, 'tone' | 'silent' | 'sound'> = {}
): EditorCommandFailure {
	return { ok: false, code, message, ...options };
}

/** Identity helper that infers a command's argument and result types. */
export function defineEditorCommand<A, Res extends EditorCommandResult>(
	command: EditorCommand<A, Res>
): EditorCommand<A, Res> {
	return command;
}
