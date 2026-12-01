import { m } from '#lib/paraglide/messages.js';
import type { DeveloperQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createDeveloperQueryAPI(transport: QueryTransport): DeveloperQueryAPI {
	return {
		async listAPITokens(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.settings_tokens_load_failed(),
				request: (requestSignal) => transport.GET('/api-tokens', { signal: requestSignal })
			});
			return data;
		},
		async listMCPActivity(limit, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_mcp_activity(),
				request: (requestSignal) =>
					transport.GET('/mcp/activity', {
						params: { query: { limit } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const developerQueryAPI = createDeveloperQueryAPI(client);
