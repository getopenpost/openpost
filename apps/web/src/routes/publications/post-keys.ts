import { triageCommand } from '#lib/inbox-triage.ts';

const POSTS = '[data-post-id]';
const OPEN = ':is(.item-target, [data-post-open])';

/** Puts focus back on a post whose link was just swapped for a button, or the other way. */
export function focusPost(root: HTMLElement, id: string) {
	root
		.querySelector<HTMLElement>(`[data-post-id="${CSS.escape(id)}"] ${OPEN}`)
		?.focus({ preventScroll: true });
}

/** The post that holds focus. */
export function focusedPost(): string {
	return document.activeElement?.closest<HTMLElement>(POSTS)?.dataset.postId ?? '';
}

/**
 * Moves through posts with the arrows or j and k. Enter needs nothing here: focus sits on the
 * post's own link. Returns the post `x` was pressed on.
 */
export function handlePostKey(event: KeyboardEvent, root: HTMLElement): string {
	if (event.defaultPrevented || event.isComposing) return '';
	const target = event.target instanceof Element ? event.target : null;
	const within = (selector: string) => Boolean(target?.closest(selector));
	const current = target?.closest<HTMLElement>(POSTS);
	if (current && !root.contains(current)) return '';
	if (event.key === 'x' && current)
		return canPick(event, within) ? (current.dataset.postId ?? '') : '';
	const command = triageCommand(event, within);
	if (command !== 'next' && command !== 'previous') return '';
	// The arrows keep scrolling the page until a post is in hand.
	if (event.key.startsWith('Arrow') && !current) return '';
	const links = [...root.querySelectorAll<HTMLElement>(`${POSTS} ${OPEN}`)];
	const at = links.findIndex((link) => current?.contains(link));
	const next = links[at < 0 ? 0 : at + (command === 'next' ? 1 : -1)];
	if (!next) return '';
	event.preventDefault();
	next.focus({ preventScroll: true });
	next.closest(POSTS)?.scrollIntoView({ block: 'nearest' });
	return '';
}

function canPick(event: KeyboardEvent, within: (selector: string) => boolean) {
	return (
		!event.repeat &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.altKey &&
		!within('input, textarea, select, [contenteditable], [role="menu"], [role="dialog"]')
	);
}
