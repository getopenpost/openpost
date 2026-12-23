import type { components } from '#lib/api/types.js';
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
