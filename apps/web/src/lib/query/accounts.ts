import { m } from '#lib/paraglide/messages.js';
import type { QueryClient } from '@tanstack/query-core';
import { accountMutationCachePlan, type AccountCatalogQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { executeQueryCachePlan } from './cache-plan';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createAccountCatalogQueryAPI(transport: QueryTransport): AccountCatalogQueryAPI {
	return {
		async connectionLinks(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.accounts_links_failed(),
				request: (requestSignal) =>
					transport.GET('/connection-links', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal,
						cache: 'no-store'
					})
			});
			return data ?? [];
		},
		// Read stored grants once per workspace. Resolving a post may refresh tokens or call a provider.
		async publishingReadiness(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.accounts_access_failed(),
				request: (requestSignal) =>
					transport.GET('/provider-readiness', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async zernioSettings(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.accounts_zernio_load_failed(),
				request: (requestSignal) =>
					transport.GET('/accounts/zernio', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal,
						cache: 'no-store'
					})
			});
			return data;
		},
		async listAccountProviders(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_account_providers(),
				request: (requestSignal) =>
					transport.GET('/accounts/providers', {
						params: { query: { workspace_id: workspaceId || undefined } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const accountCatalogQueryAPI = createAccountCatalogQueryAPI(client);

export async function invalidateAccountMutationDependencies(
	cache: Pick<QueryClient, 'invalidateQueries' | 'removeQueries'>,
	workspaceID: string
) {
	await executeQueryCachePlan(cache, accountMutationCachePlan(workspaceID));
}
