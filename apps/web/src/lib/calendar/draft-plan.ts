/**
 * Tentative dates for drafts. Planning a draft only sets its authored
 * `scheduled_at`; the post stays a draft and is never queued or published.
 */

import type { DateValue } from '@internationalized/date';
import {
	isFutureSchedule,
	workspaceScheduleToISO
} from '#lib/components/compose/schedule-timezone.ts';

/** Drag data type for a sidebar draft dragged onto the Calendar. */
export const DRAFT_DRAG_TYPE = 'application/x-openpost-draft';

export type PlannableDraft = {
	id: string;
	workspaceId: string;
	revision: number;
	title: string;
	scheduledAt: string;
};

const MINUTES_PER_DAY = 24 * 60;
const DEFAULT_DRAFT_MINUTES = 9 * 60;
const SLOT_MINUTES = 15;

/**
 * Time a draft gets when dropped on a whole day: its current planned time,
 * otherwise 09:00. Today uses the next quarter hour that is still ahead.
 * Returns '' when no slot remains today.
 */
export function defaultDraftTime(
	dayKey: string,
	todayKey: string,
	nowMinutes: number,
	currentTime = ''
): string {
	let minutes = currentTime ? clockMinutes(currentTime) : DEFAULT_DRAFT_MINUTES;
	if (dayKey === todayKey && minutes <= nowMinutes) {
		minutes = (Math.floor(nowMinutes / SLOT_MINUTES) + 1) * SLOT_MINUTES;
	}
	if (minutes >= MINUTES_PER_DAY) return '';
	return formatClock(minutes);
}

export type DraftSchedule = { scheduledAt: string } | { error: 'past' | 'nonexistent' };

/**
 * Resolves a draft's planned day and time to an instant. A local time that
 * daylight saving skips is reported as nonexistent and never adjusted.
 * An empty time means no slot remains, which counts as past.
 */
export function draftScheduleAt(
	date: DateValue,
	time: string,
	timeZone: string,
	now = Date.now()
): DraftSchedule {
	if (!time) return { error: 'past' };
	const scheduledAt = workspaceScheduleToISO(date, time, timeZone);
	if (!scheduledAt) return { error: 'nonexistent' };
	if (!isFutureSchedule(scheduledAt, now)) return { error: 'past' };
	return { scheduledAt };
}

/** Whether a dragged draft may land on a Calendar showing these workspaces. */
export function canDropDraft(
	draft: Pick<PlannableDraft, 'workspaceId'> | null,
	viewerWorkspaceId: string,
	visibleWorkspaceIds: readonly string[],
	canEdit: boolean
): boolean {
	return Boolean(
		draft &&
		canEdit &&
		draft.workspaceId === viewerWorkspaceId &&
		visibleWorkspaceIds.includes(draft.workspaceId)
	);
}

/** Enough of a draft's first line to recognise it in a message. */
export function shortDraftTitle(title: string, limit = 32): string {
	const line = title.trim().split('\n', 1)[0].trim();
	const letters = [...new Intl.Segmenter().segment(line)].map(({ segment }) => segment);
	if (letters.length <= limit) return line;
	const cut = letters.slice(0, limit).join('');
	const space = `${cut}${letters[limit]}`.lastIndexOf(' ');
	return `${(space > cut.length / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?]+$/u, '')}…`;
}

function clockMinutes(value: string): number {
	const [hour, minute] = value.split(':').map(Number);
	return (hour || 0) * 60 + (minute || 0);
}

function formatClock(minutes: number): string {
	return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
