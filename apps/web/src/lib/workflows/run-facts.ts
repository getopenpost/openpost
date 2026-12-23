import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { formatClockTime } from '#lib/relative-time.ts';
import { m } from '#lib/paraglide/messages.js';
import { findStep } from './catalog';
import type { Run, Step } from './api';
import { stepLocations } from './operations';

type RunSummary = components['schemas']['WorkflowRunSummary'];
type RunLike = Pick<Run, 'state' | 'mode' | 'definition'>;

const commentActions = new Set<Step['kind']>([
	'comment_reply',
	'private_comment_reply',
	'comment_handoff'
]);

export function runFinished(state: string): boolean {
	return state === 'succeeded' || state === 'failed' || state === 'cancelled';
}

/** Comment replies hold one claim per comment, so only their original run may answer it. */
export function canRetryRun(run: RunLike, role: string | undefined): boolean {
	return (
		runFinished(run.state) &&
		run.mode !== 'test' &&
		run.definition.source.kind !== 'comment_received' &&
		![...stepLocations(run.definition.steps)].some(({ step }) => commentActions.has(step.kind)) &&
		(role === 'admin' || (run.mode === 'preview' && role === 'editor'))
	);
}

/** What a completed live run left behind, from its last lasting action. */
export function runResult(run: Pick<RunSummary, 'definition' | 'steps'>): string {
	const done = (run.steps ?? [])
		.filter((step) => step.state === 'succeeded')
		.map((step) => findStep(run.definition.steps, step.step_id)?.kind);
	if (done.includes('schedule')) return m.workflows_result_scheduled();
	if (done.includes('create_draft') || done.includes('build_draft'))
		return m.workflows_result_drafted();
	if (
		done.includes('reply') ||
		done.includes('comment_reply') ||
		done.includes('private_comment_reply')
	)
		return m.workflows_result_replied();
	return m.common_completed();
}

/** The clock time today, with its date on any other day. */
export function formatStepTime(value: string | null | undefined): string {
	const date = new Date(value ?? '');
	if (Number.isNaN(date.getTime())) return '';
	if (date.toDateString() === new Date().toDateString()) return formatClockTime(date);
	return new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	}).format(date);
}

/** How long a step took, or nothing when the run did not record it. */
export function formatDuration(step: {
	started_at?: string | null;
	completed_at?: string | null;
}): string {
	const taken = Date.parse(step.completed_at ?? '') - Date.parse(step.started_at ?? '');
	if (!Number.isFinite(taken) || taken < 0) return '';
	const [value, unit] =
		taken < 1000
			? [Math.max(1, taken), 'millisecond']
			: taken < 60_000
				? [taken / 1000, 'second']
				: [taken / 60_000, 'minute'];
	return new Intl.NumberFormat(getLocaleTag(), {
		style: 'unit',
		unit,
		unitDisplay: 'short',
		maximumFractionDigits: taken < 1000 ? 0 : 1
	}).format(value);
}
