import { goto } from '$app/navigation';
import { fromStore } from 'svelte/store';
import { resolveAppPath } from '#lib/app-path.ts';
import { auth } from '#lib/stores/auth.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { isHostedEdition } from '#lib/edition.ts';
import { m } from '#lib/paraglide/messages.js';

const session = fromStore(auth);

export function isSupportOwner() {
	return isHostedEdition() && !!session.current.user?.is_cloud_owner;
}

/** Whether this person can message Rodrigo from the page. */
export function founderChatAvailable() {
	return isHostedEdition() && !isSupportOwner() && !!session.current.user;
}

export function openFeedback() {
	if (isSupportOwner()) {
		void goto(resolveAppPath('/settings?tab=owner-inbox'));
		return;
	}
	ui.openFeedback();
}

export function feedbackLabel() {
	if (isSupportOwner()) return m.owner_customer_inbox();
	return isHostedEdition() ? m.founder_message() : m.feedback_open();
}
