import { notificationInbox } from '#lib/stores/notifications.svelte.ts';

/** The server leaves a notice only about AI work that took longer than this. */
const NOTICE_AFTER_MS = 20_000;

interface FinishedWork {
	id: string;
	created_at?: string;
	updated_at?: string;
}

/** Reads the notice about work whose result is on screen, so nobody is told what they can see. */
export function readFinishedNotice(workspaceId: string, work: FinishedWork) {
	const took = Date.parse(work.updated_at ?? '') - Date.parse(work.created_at ?? '');
	if (took > NOTICE_AFTER_MS) void notificationInbox.readAIWork(workspaceId, work.id);
}
