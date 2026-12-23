import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { openPostQueryKeys, seedPublicationDetail } from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { toUserMessage } from '#lib/errors.ts';
import { showToast } from '#lib/toast.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { m } from '#lib/paraglide/messages.js';
import { formatPlannedDay } from './calendar-format.ts';
import { shortDraftTitle, type PlannableDraft } from './draft-plan.ts';

type Publication = components['schemas']['PublicationResponse'];

/**
 * Sets a draft's tentative date, or takes it off when `scheduledAt` is empty. Sends only the schedule so the draft keeps
 * its status, content and destinations. Returns null when the session or
 * workspace changed before the response arrived.
 */
export async function planDraft(
	draft: PlannableDraft,
	scheduledAt: string,
	timeZone: string
): Promise<Publication | null> {
	const session = captureQueryMutationSession();
	const { data, error, response } = await client.PUT('/publications/{id}', {
		params: { path: { id: draft.id } },
		body: scheduledAt
			? { expected_revision: draft.revision, scheduled_at: scheduledAt }
			: { expected_revision: draft.revision, clear_schedule: true }
	});
	if (!settleQueryMutationSession(session, response)) return null;
	if (error || !data) throw new Error(error?.detail || m.calendar_plan_draft_failed());
	const reconciled = await reconcileQueryMutation(queryClient, session, {
		reconcile: () => seedPublicationDetail(queryClient, data, draft.workspaceId),
		invalidate: [
			{
				queryKey: openPostQueryKeys.publications.list(draft.workspaceId)
			}
		]
	});
	if (!reconciled) return null;
	ui.triggerRefresh({
		workspaceId: draft.workspaceId,
		scopes: ['calendar', 'drafts'],
		dateKeys: [draft.scheduledAt, scheduledAt]
			.map((value) => (value ? workspaceDateKeyFromISO(value, timeZone) : ''))
			.filter((value): value is string => Boolean(value))
	});
	return data;
}

/** Says when a draft is planned for. Undo gives back the date it had, unless that has passed. */
export function announcePlan(
	draft: PlannableDraft,
	planned: Publication,
	scheduledAt: string,
	timeZone: string,
	/** Where the page keeps its own way back. */
	undo?: () => void
) {
	const session = captureQueryMutationSession();
	const previous = draft.scheduledAt;
	const canUndo = !previous || Date.parse(previous) > Date.now();
	showToast(
		m.calendar_planned_draft({
			date: formatPlannedDay(scheduledAt, timeZone),
			title: shortDraftTitle(draft.title)
		}),
		'neutral',
		{
			id: 'calendar-move',
			actionLabel: canUndo ? m.common_undo() : undefined,
			onAction: () => {
				if (!queryMutationSessionIsCurrent(session)) return;
				if (undo) return undo();
				planDraft({ ...draft, revision: planned.revision, scheduledAt }, previous, timeZone).catch(
					(cause) => showToast(toUserMessage(cause, m.calendar_plan_draft_failed()), 'error')
				);
			}
		}
	);
}
