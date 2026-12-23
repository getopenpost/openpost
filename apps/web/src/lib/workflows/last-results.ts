import { workflowRunQueryOptions, workflowRunSummariesQueryOptions } from '@openpost/query-catalog';
import type { WorkflowRunSummary } from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import { workflowQueryAPI } from '#lib/query/workflows.ts';
import type { Definition, Run, WorkflowData } from './api';
import { exampleSource } from './catalog';

/** Reading back a long series of single step tests would cost more than it shows. */
const MOST_RUNS = 8;

/** The runs that hold the newest result of each step, newest first. */
export function resultRuns<T extends Pick<WorkflowRunSummary, 'mode' | 'state' | 'steps'>>(
	runs: readonly T[]
): T[] {
	const held = new Set<string>();
	const chosen: T[] = [];
	for (const run of runs) {
		if (run.state !== 'succeeded' && run.state !== 'failed') continue;
		// A test covers one step. Any other run covers them all, so nothing older counts.
		const whole = run.mode !== 'test';
		if (whole || run.steps?.some((step) => !held.has(step.step_id))) chosen.push(run);
		if (whole || chosen.length === MOST_RUNS) break;
		for (const step of run.steps ?? []) held.add(step.step_id);
	}
	return chosen;
}

/** What started these runs, when it is still what this trigger hands over. */
export function lastSource(
	runs: readonly Pick<Run, 'mode' | 'definition' | 'source'>[],
	kind: Definition['source']['kind']
): WorkflowData | undefined {
	const names = Object.keys(exampleSource(kind));
	return runs.find(({ mode, definition, source }) => {
		// A test does not record its trigger, only the data it was given.
		if (mode === 'test') return names.every((name) => Object.hasOwn(source ?? {}, name));
		return definition.source.kind === kind && Object.keys(source ?? {}).length > 0;
	})?.source;
}

/** Oldest first, so a newer result replaces an older one. */
export async function readLastRuns(workspaceID: string, workflowID: string): Promise<Run[]> {
	const summaries = await queryClient.fetchQuery(
		workflowRunSummariesQueryOptions(workflowQueryAPI, workspaceID, workflowID)
	);
	const runs = await Promise.all(
		resultRuns(summaries).map((run) =>
			queryClient.fetchQuery(workflowRunQueryOptions(workflowQueryAPI, workspaceID, run.id))
		)
	);
	return runs.reverse();
}
