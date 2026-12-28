import {
	analyticsQueryKeys,
	createOpenPostQueryError,
	openPostQueryPolicy,
	openPostWorkspaceKey
} from '@openpost/query-catalog';
import type { QueryFunctionContext } from '@tanstack/svelte-query';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { captureQueryMutationSession } from './authorization-boundary.ts';
import { queryClient } from './client.ts';
import { reconcileQueryMutation } from './mutation-reconciliation.ts';
import { queryGET } from './transport.ts';

type Schemas = components['schemas'];
export type ExternalAnalyticsState = Schemas['ExternalAnalyticsState'];
export type ExternalAnalyticsChange = Pick<
	Schemas['ConfigureExternalAnalyticsInputBody'],
	'enabled' | 'automatic' | 'history_days' | 'allow_paid_reads'
>;

export const externalAnalyticsAPI = {
	async read(workspaceId: string, accountId: string, signal: AbortSignal) {
		const { data } = await queryGET({
			signal,
			fallback: m.external_posts_load_failed(),
			request: (requestSignal) =>
				client.GET('/analytics/external/{account_id}', {
					params: {
						path: { account_id: accountId },
						query: { workspace_id: workspaceId }
					},
					signal: requestSignal
				})
		});
		return data;
	},
	async configure(workspaceId: string, accountId: string, change: ExternalAnalyticsChange) {
		const { data, error, response } = await client.PUT('/analytics/external/{account_id}', {
			params: { path: { account_id: accountId } },
			body: { workspace_id: workspaceId, ...change }
		});
		if (error || !data)
			throw createOpenPostQueryError(response.status, error, m.external_posts_save_failed());
		return data;
	},
	async track(workspaceId: string, accountId: string, url: string) {
		const { data, error, response } = await client.POST('/analytics/external/{account_id}/track', {
			params: { path: { account_id: accountId } },
			body: { workspace_id: workspaceId, url }
		});
		if (response.status === 429) throw new UserFacingError(m.external_posts_links_full());
		if (error || !data)
			throw createOpenPostQueryError(response.status, error, m.external_posts_track_failed());
		return data;
	}
};

const stateKey = (workspaceId: string, accountId: string) =>
	openPostWorkspaceKey(workspaceId, 'analytics-external', accountId);

/** How soon the state can say something new, or false when only the next scheduled check can. */
export function externalPollInterval(state: ExternalAnalyticsState | undefined): number | false {
	if (!state?.enabled || !state.supported) return false;
	if (state.status === 'pending' || state.links.some(({ status }) => status === 'pending'))
		return 5_000;
	return state.status === 'partial' || state.measured < state.tracked ? 30_000 : false;
}

export function externalAnalyticsQueryOptions(workspaceId: string, accountId: string) {
	const queryKey = stateKey(workspaceId, accountId);
	return {
		...openPostQueryPolicy(0),
		queryKey,
		enabled: Boolean(workspaceId && accountId),
		queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
			externalAnalyticsAPI.read(workspaceId, accountId, signal),
		refetchInterval: (query: { state: { data: ExternalAnalyticsState | undefined } }) =>
			externalPollInterval(query.state.data)
	};
}

/** Saves one change and shows its answer, over any read that started before it. */
export async function changeExternalAnalytics(
	workspaceId: string,
	accountId: string,
	change: () => Promise<ExternalAnalyticsState>
) {
	const session = captureQueryMutationSession();
	const queryKey = stateKey(workspaceId, accountId);
	const state = await change();
	await reconcileQueryMutation(queryClient, session, {
		cancel: [{ queryKey }],
		reconcile: () => queryClient.setQueryData(queryKey, state)
	});
	return state;
}

/** New posts or numbers arrived, so what Analytics shows is out of date. */
export const refreshExternalResults = (workspaceId: string) =>
	queryClient.invalidateQueries({
		queryKey: analyticsQueryKeys.all(workspaceId)
	});
