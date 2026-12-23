import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { ApiProblem } from '#lib/errors.ts';
import { CreationAttempt } from '#lib/query/creation-attempt.ts';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { schedulingQueryKeys, workflowQueryKeys } from '@openpost/query-catalog';
import { m } from '#lib/paraglide/messages.js';
export type Workflow = components['schemas']['Workflow'];
export type Definition = components['schemas']['WorkflowDefinition'];
export type Step = components['schemas']['WorkflowStep'];
export type Value = components['schemas']['WorkflowValue'];
export type Run = components['schemas']['WorkflowRun'];
export type Source = components['schemas']['WorkflowSource'];
export type Connection = components['schemas']['WorkflowConnection'];
export type WorkflowData = components['schemas']['WorkflowNodeTestRequest']['data'];
export type Save = components['schemas']['WorkflowSaveRequest'];

async function mutation<T>(
	ws: string,
	request: () => Promise<{ data?: T; error?: { detail?: string }; response: Response }>
): Promise<T> {
	if (workspaceCtx.currentWorkspace?.id !== ws)
		throw new DOMException('Workspace changed', 'AbortError');
	const session = captureQueryMutationSession();
	const result = await request();
	if (
		!settleQueryMutationSession(session, result.response) ||
		workspaceCtx.currentWorkspace?.id !== ws
	)
		throw new DOMException('Workspace changed', 'AbortError');
	if (result.error || !result.data)
		throw new ApiProblem(
			result.response.status,
			result.error?.detail || m.workflows_operation_failed()
		);
	void queryClient.invalidateQueries({ queryKey: workflowQueryKeys.all(ws) });
	return result.data;
}
export function saveWorkflow(ws: string, id: string, body: Save) {
	return mutation(ws, () =>
		client.PUT('/workflows/{id}', {
			params: { query: { workspace_id: ws }, path: { id } },
			body
		})
	);
}

type Draft = Pick<Save, 'name' | 'definition'>;
type DraftSource = string | { postID: string; revision: number; minutes: number };

export function workflowDraftCreation() {
	const attempt = new CreationAttempt<Draft>();
	return async (ws: string, draft?: Draft, source?: DraftSource) => {
		const { key, defaults } = attempt.begin(
			[ws, source ?? draft],
			draft ?? {
				name: m.workflows_untitled(),
				definition: { schema: 1, source: { kind: 'manual' }, steps: [] }
			}
		);
		const workflow = await mutation(ws, () =>
			client.POST('/workflows', {
				params: { query: { workspace_id: ws }, header: { 'Idempotency-Key': key } },
				body: { ...defaults, description: '', expected_revision: 0 }
			})
		);
		attempt.reset(key);
		return workflow;
	};
}

export function publishWorkflow(ws: string, id: string, revision: number) {
	return mutation(ws, () =>
		client.POST('/workflows/{id}/publish', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { expected_revision: revision }
		})
	);
}
export function pauseWorkflow(ws: string, id: string, revision: number) {
	return mutation(ws, () =>
		client.POST('/workflows/{id}/pause', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { expected_revision: revision }
		})
	);
}
export function startRun(
	ws: string,
	id: string,
	revision: number,
	mode: 'preview' | 'live',
	source: components['schemas']['WorkflowStartInputBody']['source']
) {
	return mutation(ws, () =>
		client.POST('/workflows/{id}/runs', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { expected_revision: revision, mode, source }
		})
	);
}
export function cancelRun(ws: string, run: Run) {
	return mutation(ws, () =>
		client.POST('/workflow-runs/{id}/cancel', {
			params: { query: { workspace_id: ws }, path: { id: run.id } },
			body: { expected_revision: run.revision }
		})
	);
}
/** Starts a new run; the finished run keeps its history. */
export function retryRun(ws: string, run: Pick<Run, 'id'>, from: 'failed_step' | 'start') {
	return mutation(ws, () =>
		client.POST('/workflow-runs/{id}/retry', {
			params: { query: { workspace_id: ws }, path: { id: run.id } },
			body: { from }
		})
	);
}
export function approveRun(ws: string, run: Run, revision: number, replyText?: string) {
	const body: components['schemas']['WorkflowRevisionInputBody'] = {
		expected_revision: run.revision,
		publication_revision: revision
	};
	if (replyText !== undefined) body.reply_text = replyText;
	return mutation(ws, () =>
		client.POST('/workflow-runs/{id}/approve', {
			params: { query: { workspace_id: ws }, path: { id: run.id } },
			body
		})
	);
}
export function sampleSource(ws: string, source: Source) {
	return mutation(ws, () =>
		client.POST('/workflow-sources/sample', {
			params: { query: { workspace_id: ws } },
			body: source
		})
	);
}
export function createConnection(
	ws: string,
	body: components['schemas']['WorkflowCredentialRequest'],
	key: string
) {
	return mutation(ws, () =>
		client.POST('/workflow-connections', {
			params: { query: { workspace_id: ws }, header: { 'Idempotency-Key': key } },
			body
		})
	);
}

type RepostSettings = components['schemas']['SettingsResponse'];
/** Repost rules save as one revision, so switching one sends the others back unchanged. */
export async function setRepostPolicyEnabled(
	ws: string,
	settings: RepostSettings,
	id: string,
	enabled: boolean
) {
	const next = await mutation(ws, () =>
		client.PUT('/repost-automation', {
			body: {
				workspace_id: ws,
				expected_revision: settings.revision,
				policies: (settings.policies ?? []).map((policy) => ({
					id: policy.id,
					name: policy.name,
					enabled: policy.id === id ? enabled : policy.enabled,
					source_account_ids: policy.source_account_ids,
					target_account_ids: policy.target_account_ids,
					rule: policy.rule
				}))
			}
		})
	);
	queryClient.setQueryData(schedulingQueryKeys.repostAutomation(ws), next);
	return next;
}

export function deleteWorkflow(ws: string, id: string) {
	return mutation(ws, () =>
		client.DELETE('/workflows/{id}', { params: { query: { workspace_id: ws }, path: { id } } })
	);
}

export function deleteConnection(ws: string, id: string) {
	return mutation(ws, () =>
		client.DELETE('/workflow-connections/{id}', {
			params: { query: { workspace_id: ws }, path: { id } }
		})
	);
}

export function rotateConnection(ws: string, id: string, token: string) {
	return mutation(ws, () =>
		client.PUT('/workflow-connections/{id}', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { token }
		})
	);
}

export function testNode(
	ws: string,
	id: string,
	revision: number,
	stepID: string,
	data: WorkflowData
) {
	return mutation(ws, () =>
		client.POST('/workflows/{id}/test-node', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { expected_revision: revision, step_id: stepID, data }
		})
	);
}

export function stopWorkflowReplies(ws: string, id: string, revision: number) {
	return mutation(ws, () =>
		client.POST('/workflows/{id}/stop-replies', {
			params: { query: { workspace_id: ws }, path: { id } },
			body: { expected_revision: revision }
		})
	);
}
export function takeOverComment(ws: string, id: string) {
	return mutation(ws, () =>
		client.POST('/engagement/{id}/automation/stop', {
			params: { query: { workspace_id: ws }, path: { id } }
		})
	);
}
