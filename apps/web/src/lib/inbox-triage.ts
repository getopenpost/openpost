/** Keyboard triage for Inbox lists: j/k move, r replies, e archives. */
export type TriageCommand = 'next' | 'previous' | 'reply' | 'archive';

const COMMANDS = new Map<string, TriageCommand>([
	['j', 'next'],
	['k', 'previous'],
	['r', 'reply'],
	['e', 'archive']
]);

/** Where focus sits for a key press: typing in a field, or inside a dialog or menu. */
const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const OWNS_KEYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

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
	if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
	const command = COMMANDS.get(event.key);
	if (!command || targetWithin(TYPING) || targetWithin(OWNS_KEYS)) return null;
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

interface ThreadItem {
	id: string;
	remote_id: string;
	parent_remote_id: string;
	created_at: string;
	remote_created_at?: string;
}

function time(item: ThreadItem): number {
	return new Date(item.remote_created_at || item.created_at).getTime() || 0;
}

/**
 * Orders one post's comments for triage: the newest top-level comments
 * first, each followed by its replies in conversation order.
 */
export function orderTriageThread<T extends ThreadItem>(source: readonly T[]): T[] {
	const ids = new Set(source.map((item) => item.remote_id));
	const children = new Map<string, T[]>();
	for (const item of source) {
		const parent = ids.has(item.parent_remote_id) ? item.parent_remote_id : '';
		children.set(parent, [...(children.get(parent) ?? []), item]);
	}
	const ordered: T[] = [];
	const seen = new Set<string>();
	const append = (parent: string) => {
		const siblings = children.get(parent) ?? [];
		const sorted = siblings.toSorted((left, right) =>
			parent === '' ? time(right) - time(left) : time(left) - time(right)
		);
		for (const item of sorted) {
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			ordered.push(item);
			append(item.remote_id);
		}
	};
	append('');
	// A reply cycle has no root; keep its items rather than dropping them.
	for (const item of source) if (!seen.has(item.id)) ordered.push(item);
	return ordered;
}

interface InboxItem extends ThreadItem {
	social_account_id: string;
	rendition_id?: string;
	publication_id?: string;
	conversation_remote_id: string;
	kind?: string;
	subject?: { remote_id?: string };
}

function threadKey(item: InboxItem): string {
	return item.rendition_id
		? 'variant:' + item.rendition_id
		: JSON.stringify([
				item.social_account_id,
				item.kind || 'comment',
				item.conversation_remote_id || item.subject?.remote_id || item.id
			]);
}

export function groupTriageItems<T extends InboxItem>(items: readonly T[]) {
	const byPost = Map.groupBy(items, (item) =>
		item.publication_id ? 'post:' + item.publication_id : threadKey(item)
	);
	return Array.from(byPost, ([key, post]) => {
		const threads = Array.from(
			Map.groupBy(post, (item) => threadKey(item)),
			([key, comments]) => ({
				key,
				items: orderTriageThread(comments),
				newest: Math.max(...comments.map(time))
			})
		).sort((a, b) => b.newest - a.newest);
		return { key, threads, newest: threads[0].newest };
	}).sort((a, b) => b.newest - a.newest);
}
