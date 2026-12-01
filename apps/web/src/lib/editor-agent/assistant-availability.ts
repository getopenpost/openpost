import { m } from '#lib/paraglide/messages.js';

export interface AssistantUnavailable {
	message: string;
	/** What the reader can do next: open the plan settings or check again. */
	action: 'plan' | 'retry' | null;
}

/**
 * Explains why the editor assistant cannot run, from the server's availability reason or a failed
 * status check, with the one next step the reader can take.
 */
export function assistantUnavailable(
	reason: string | undefined,
	statusCheckFailed: boolean
): AssistantUnavailable {
	switch (reason) {
		case 'paid_plan_required':
			return { message: m.editor_agent_paid_plan_required(), action: 'plan' };
		case 'not_configured':
			return { message: m.editor_agent_not_configured(), action: null };
		case 'no_edit_access':
			return { message: m.editor_agent_no_edit_access(), action: null };
		case 'billing_unavailable':
			return { message: m.editor_agent_billing_unavailable(), action: 'retry' };
	}
	return statusCheckFailed
		? { message: m.editor_agent_status_failed(), action: 'retry' }
		: { message: m.editor_agent_unavailable(), action: null };
}
