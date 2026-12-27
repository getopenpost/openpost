import { isHostedEdition } from '#lib/edition.ts';
import { m } from '#lib/paraglide/messages.js';

export function feedbackLabel() {
	return isHostedEdition() ? m.founder_message() : m.feedback_open();
}
