import { m } from '#lib/paraglide/messages.js';
import type { GrowthQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createGrowthQueryAPI(transport: QueryTransport): GrowthQueryAPI {
	return {
		async getGrowth(workspaceId, accountId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_growth(),
				request: (requestSignal) =>
					transport.GET('/growth', {
						params: { query: { workspace_id: workspaceId, account_id: accountId } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const growthQueryAPI = createGrowthQueryAPI(client);
