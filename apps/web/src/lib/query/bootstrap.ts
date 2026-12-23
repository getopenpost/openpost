import { m } from '#lib/paraglide/messages.js';
import type { AppBootstrapQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { takeStartBootstrap } from '#lib/start-writing.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createAppBootstrapQueryAPI(transport: QueryTransport): AppBootstrapQueryAPI {
	return {
		async getAppBootstrap(preferredWorkspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_app_state(),
				request: (requestSignal) =>
					transport.GET('/app/bootstrap', {
						params: {
							query: {
								preferred_workspace_id: preferredWorkspaceId ?? undefined
							}
						},
						signal: requestSignal,
						fetch: takeStartBootstrap(preferredWorkspaceId)
					})
			});
			return data;
		}
	};
}

export const appBootstrapQueryAPI = createAppBootstrapQueryAPI(client);
