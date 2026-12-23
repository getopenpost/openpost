/** Keyboard triage for the Inbox: move, reply, finish and undo without leaving the keys. */
export type TriageCommand =
	| 'next'
	| 'previous'
	| 'reply'
	| 'done'
	| 'follow-up'
	| 'history'
	| 'undo'
	| 'back'
	| 'help';

const COMMANDS = new Map<string, TriageCommand>([
	['j', 'next'],
	['ArrowDown', 'next'],
	['k', 'previous'],
	['ArrowUp', 'previous'],
	['r', 'reply'],
	['e', 'done'],
	['f', 'follow-up'],
	['h', 'history'],
	['u', 'undo'],
	['Escape', 'back'],
	['?', 'help']
]);

/** Where focus sits for a key press: typing in a field, or inside a dialog or menu. */
const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const OWNS_KEYS =
	'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]';
/** The open conversation and the history beside it scroll with the arrows. */
const OWNS_ARROWS = '[data-inbox-conversation], [data-inbox-history]';

/**
 * The triage command for a key press, or null when the key belongs to
 * something else: typing in a field, a shortcut with a modifier, or a press
 * inside a dialog or menu that owns its own keys. `targetWithin` reports
 * whether the event target sits inside an element matching a selector.
 */
export function triageCommand(
	event: Pick<
		KeyboardEvent,
		'key' | 'defaultPrevented' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
	>,
	targetWithin: (selector: string) => boolean
): TriageCommand | null {
	if (event.defaultPrevented || event.isComposing) return null;
	// Layouts reach "?" through different modifiers, so only its character counts.
	if (event.metaKey || event.ctrlKey || event.altKey || (event.shiftKey && event.key !== '?'))
		return null;
	const command = COMMANDS.get(event.key);
	if (!command || targetWithin(TYPING) || targetWithin(OWNS_KEYS)) return null;
	if (event.key.startsWith('Arrow') && targetWithin(OWNS_ARROWS)) return null;
	return command;
}

/** Cmd+Enter on macOS and Ctrl+Enter elsewhere submits a reply. */
export function isSubmitShortcut(
	event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'isComposing'>
): boolean {
	return event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing;
}

const REPLY_LIMIT_PLATFORMS = new Set(['bluesky', 'threads', 'mastodon']);

/**
 * The character limit a reply on `platformKey` must fit, when OpenPost knows
 * it for every account on that network. X follows the account's verified
 * tier; premium accounts have no practical reply limit to show.
 */
export function replyCharacterLimit(
	platformKey: string,
	limitProfile: string | undefined,
	limits: Readonly<Record<string, { charLimit: number }>>
): number | undefined {
	if (platformKey === 'x') return limitProfile === 'x-premium' ? undefined : limits.x?.charLimit;
	return REPLY_LIMIT_PLATFORMS.has(platformKey) ? limits[platformKey]?.charLimit : undefined;
}
