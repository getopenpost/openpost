import {
	crosspostItemsInfiniteQueryOptions,
	crosspostMutationCachePlan,
	crosspostQueryKeys,
	crosspostSettingsQueryOptions,
	type CrosspostQueryAPI,
	type CrosspostRule,
	type CrosspostRuleInput,
	type CrosspostSettings
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { apiProblem } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { executeQueryCachePlan } from '#lib/query/cache-plan.ts';
import { queryClient } from '#lib/query/client.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { queryGET } from '#lib/query/transport.ts';

const crosspostQueryAPI: CrosspostQueryAPI = {
	async getCrosspostSettings(workspaceId, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.copies_load_failed(),
			request: (requestSignal) =>
				client.GET('/crosspost-rules', {
					params: { query: { workspace_id: workspaceId } },
					signal: requestSignal
				})
		});
		return data;
	},
	async listCrosspostItems(workspaceId, cursor, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.copies_load_failed(),
			request: (requestSignal) =>
				client.GET('/crosspost-items', {
					params: { query: { workspace_id: workspaceId, cursor: cursor || undefined } },
					signal: requestSignal
				})
		});
		return data;
	}
};

export const crosspostSettingsQuery = (workspaceId: string) =>
	crosspostSettingsQueryOptions(crosspostQueryAPI, workspaceId);

export const crosspostItemsQuery = (workspaceId: string) =>
	crosspostItemsInfiniteQueryOptions(crosspostQueryAPI, workspaceId);

/** Shows the server's answer at once and reads the rest of the page again behind it. */
async function write<T>(
	workspaceId: string,
	request: () => Promise<{ data?: T; error?: unknown; response: Response }>,
	apply?: (settings: CrosspostSettings, answer: T) => CrosspostSettings
): Promise<T> {
	const session = captureQueryMutationSession();
	const result = await request();
	settleQueryMutationSession(session, result.response);
	if (result.error || !result.response.ok) throw apiProblem(result);
	// SAFETY: openapi-fetch leaves `data` out only for an answer without a body, where T is undefined.
	const answer = result.data as T;
	const plan = crosspostMutationCachePlan(workspaceId);
	const current = await reconcileQueryMutation(queryClient, session, {
		cancel: plan.invalidate,
		reconcile: () =>
			queryClient.setQueryData<CrosspostSettings>(
				crosspostQueryKeys.settings(workspaceId),
				(settings) => settings && apply?.(settings, answer)
			)
	});
	if (current) void executeQueryCachePlan(queryClient, plan);
	return answer;
}

const withRule = (settings: CrosspostSettings, rule: CrosspostRule): CrosspostSettings => ({
	...settings,
	rules: settings.rules.some(({ id }) => id === rule.id)
		? settings.rules.map((listed) => (listed.id === rule.id ? rule : listed))
		: [...settings.rules, rule]
});

export function createCopyRule(workspaceId: string, input: CrosspostRuleInput) {
	return write(
		workspaceId,
		() => client.POST('/crosspost-rules', { body: { workspace_id: workspaceId, ...input } }),
		withRule
	);
}

export function updateCopyRule(
	workspaceId: string,
	rule: Pick<CrosspostRule, 'id' | 'revision'>,
	input: CrosspostRuleInput
) {
	return write(
		workspaceId,
		() =>
			client.PUT('/crosspost-rules/{rule_id}', {
				params: { path: { rule_id: rule.id } },
				body: { workspace_id: workspaceId, expected_revision: rule.revision, ...input }
			}),
		withRule
	);
}

export function deleteCopyRule(workspaceId: string, ruleId: string) {
	return write(
		workspaceId,
		() =>
			client.DELETE('/crosspost-rules/{rule_id}', {
				params: { path: { rule_id: ruleId }, query: { workspace_id: workspaceId } }
			}),
		(settings) => ({ ...settings, rules: settings.rules.filter(({ id }) => id !== ruleId) })
	);
}

export function checkCopyRule(workspaceId: string, ruleId: string) {
	return write(
		workspaceId,
		() =>
			client.POST('/crosspost-rules/{rule_id}/check', {
				params: { path: { rule_id: ruleId }, query: { workspace_id: workspaceId } }
			}),
		withRule
	);
}

/** Prepares a post for the accounts that did not get a copy and returns its ID. */
export async function draftCopy(workspaceId: string, itemId: string): Promise<string> {
	const answer = await write(workspaceId, () =>
		client.POST('/crosspost-items/{item_id}/draft', {
			params: { path: { item_id: itemId }, query: { workspace_id: workspaceId } }
		})
	);
	return answer.publication_id;
}

/** Reads the rules again, for a save that was made on an older version of one. */
export async function latestCopyRule(
	workspaceId: string,
	ruleId: string
): Promise<CrosspostRule | undefined> {
	const settings = await queryClient.query({
		...crosspostSettingsQuery(workspaceId),
		staleTime: 0
	});
	return settings.rules.find(({ id }) => id === ruleId);
}
