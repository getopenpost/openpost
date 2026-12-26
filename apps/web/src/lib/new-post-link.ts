import { goto } from '$app/navigation';
import { resolveAppPath } from '#lib/app-path.ts';
import { isBrowserHandledClick } from '#lib/app-navigation.ts';
import { ui } from '#lib/stores/ui.svelte.ts';

/**
 * The address of a new post whatever page the app starts on: `/` alone opens the start page someone
 * chose. `app.html` recognises it when a page loads, so it also works in a new tab.
 */
export const newPostHref = resolveAppPath('/compose');

/** A plain click starts the post here, without going through that address. */
export function followNewPostLink(event: MouseEvent, alreadyWriting = false) {
	if (isBrowserHandledClick(event)) return;
	event.preventDefault();
	if (ui.startNewPost() && !alreadyWriting) void goto(resolveAppPath('/'));
}
