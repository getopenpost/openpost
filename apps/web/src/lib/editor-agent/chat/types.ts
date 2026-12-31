/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operations and their results are the open JSON records of the MCP contract. */
import type { ChatSelectionKind } from './listed-commands';

/** One operation the model asked for, already checked by the server. */
export interface ChatCall {
	id: string;
	operation: string;
	arguments: Record<string, unknown>;
}

/** A message the way the server and the model read it. */
export interface WireMessage {
	role: 'user' | 'assistant' | 'tool';
	content: string;
	tool_calls?: unknown[];
	tool_call_id?: string;
	reasoning?: unknown;
	/** Base64 pictures. */
	images?: string[];
}

/** Where a change can be seen: a moment and clip, or a page and layer. */
export interface ChatPlace {
	item?: string;
	frame?: number;
	page?: string;
}

/** Where a generated file goes. The names are those the model uses. */
export interface ChatDestination {
	/** The sequence that was open, which has its own frames. */
	sequence?: string;
	after_item?: string;
	frame?: number;
	page_id?: string;
	layer_id?: string;
	background?: boolean;
}

/** A change the person can take back. */
export interface ChatEdit {
	requestID: string;
	before: string;
	after: string;
}

/** `gone`: the editor was reopened and no longer has the steps. */
export type ChatUndo = 'undone' | 'already' | 'changed' | 'gone';

export interface ChatStep {
	id: string;
	label: string;
	state: 'running' | 'done' | 'failed';
	place?: ChatPlace;
	/** Small pictures as data URLs. */
	before?: string;
	after?: string;
	/** A generation this step waits for, and where its result goes. */
	making?: { run: string; destination: ChatDestination };
	/** Why it failed, when there is more to say than that it did. */
	problem?: string;
}

export interface ChatQuestion {
	text: string;
	/** What exactly is being agreed to. */
	detail?: string;
	choices: string[];
}

export type ChatProblem = 'offline' | 'failed' | 'too_long' | 'unavailable';

/** One request with everything that came of it. */
export interface ChatTurn {
	id: string;
	request: string;
	files: string[];
	reply: string;
	steps: ChatStep[];
	edits: ChatEdit[];
	state: 'working' | 'done' | 'stopped' | 'failed';
	problem?: ChatProblem;
	undone?: boolean;
}

export interface ChatSelection {
	/** Changes when the person selects something else. */
	key: string;
	label: string;
	kind?: ChatSelectionKind;
}

export interface ChatAttachment {
	id: string;
	name: string;
	/** A smaller copy the model sees. */
	picture?: string;
}

/** How much a big change would take away, for the question before it. */
export type ChatLoss =
	| { kind: 'time'; removedSeconds: number; totalSeconds: number }
	| { kind: 'pages'; removed: number; total: number };

/** What the conversation needs from an open editor. Each editor has one. */
export interface ChatEditor {
	kind: 'video' | 'image';
	projectID: string;
	selection: () => ChatSelection | null;
	/** The commands listed for every request, and those that fit the selection. */
	commands: () => Promise<string>;
	/** The open project in a few lines. Without `selected`, "this" means nothing in particular. */
	facts: (selected: boolean) => Promise<string>;
	/** Runs an MCP operation in this tab, the same way an outside agent's request runs. */
	run: (request: ChatCall) => Promise<Record<string, unknown>>;
	place: (request: ChatCall, result?: Record<string, unknown>) => ChatPlace | undefined;
	reveal: (place: ChatPlace) => void;
	/** Keeps the project as it is now, to draw it later. */
	capture: () => (place: ChatPlace | undefined) => Promise<Blob>;
	/** Remembers how much there is; the result tells what is gone. */
	measure: () => () => ChatLoss | null;
	undo: (edits: readonly ChatEdit[]) => Promise<ChatUndo>;
	/** Where these edits are now. `gone` means the editor cannot tell any more. */
	standing: (edits: readonly ChatEdit[]) => Promise<'applied' | 'undone' | 'gone'>;
	attach: (file: File) => Promise<{ id: string; name: string }>;
	/** Finds a file the model named and returns its Media ID, saving it to Media when needed. */
	source: (reference: string, limit: { maxSeconds?: number }) => Promise<string>;
	/** Settles where a result will go, while the project still looks as the person described it. */
	destination: (wanted: ChatDestination) => ChatDestination;
	/** Brings a finished file into the project and returns the edit that shows it. */
	add: (
		mediaIDs: readonly string[],
		destination: ChatDestination,
		signal: AbortSignal
	) => Promise<ChatCall>;
}

/** `match` keeps to the project, `auto` lets the assistant choose, anything else is a saved style. */
export interface ChatStyle {
	id: string;
	version: number;
}
