import type { WorkflowQueryAPI, WorkflowRunSummaryQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';
import { m } from '#lib/paraglide/messages.js';

/** Runs that stopped to ask a person, counted beside Automations and on its Runs tab. */
export function runsWaitingForApproval(runs: { state: string }[] | undefined): number {
	return runs?.filter((run) => run.state === 'awaiting_approval').length ?? 0;
}

export const workflowQueryAPI: WorkflowQueryAPI & WorkflowRunSummaryQueryAPI = {
	async list(ws, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflows', { params: { query: { workspace_id: ws } }, signal })
		});
		return data ?? [];
	},
	async get(ws, id, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflows/{id}', {
					params: { query: { workspace_id: ws }, path: { id } },
					signal
				})
		});
		return data;
	},
	async runs(ws, id, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflow-runs', {
					params: { query: { workspace_id: ws, workflow_id: id } },
					signal
				})
		});
		return data ?? [];
	},
	async runSummaries(ws, id, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflow-run-summaries', {
					params: { query: { workspace_id: ws, workflow_id: id } },
					signal
				})
		});
		return data ?? [];
	},
	async run(ws, id, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflow-runs/{id}', {
					params: { query: { workspace_id: ws }, path: { id } },
					signal
				})
		});
		return data;
	},
	async connections(ws, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.workflows_load_failed(),
			request: (signal) =>
				client.GET('/workflow-connections', { params: { query: { workspace_id: ws } }, signal })
		});
		return data ?? [];
	}
};
