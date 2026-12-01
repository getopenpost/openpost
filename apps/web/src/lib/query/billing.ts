import { m } from '#lib/paraglide/messages.js';
import type { QueryClient } from '@tanstack/query-core';
import { billingMutationCachePlan, type BillingQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { executeQueryCachePlan } from './cache-plan';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

function createBillingQueryAPI(transport: QueryTransport): BillingQueryAPI {
	return {
		async getBillingStatus(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.settings_billing_load_failed(),
				request: (requestSignal) =>
					transport.GET('/billing/status', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getCheckoutConfig(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_checkout(),
				request: (requestSignal) =>
					transport.GET('/billing/checkout/config', { signal: requestSignal })
			});
			return data;
		}
	};
}

export const billingQueryAPI = createBillingQueryAPI(client);

export async function invalidateBillingDependencies(
	cache: Pick<QueryClient, 'invalidateQueries' | 'removeQueries'>,
	scope: { workspaceID: string; organizationID: string }
) {
	await executeQueryCachePlan(cache, billingMutationCachePlan(scope.organizationID));
}
