import type { SearchQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

export const searchQueryAPI: SearchQueryAPI = {
	async search(workspaceId, search, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.search_failed(),
			request: (requestSignal) =>
				client.GET('/search', {
					params: {
						query: {
							workspace_id: workspaceId,
							q: search.text,
							kind: search.kind ? [search.kind] : undefined,
							platform: search.platform || undefined,
							from: search.from || undefined,
							sort: search.sort,
							limit: search.limit
						}
					},
					signal: requestSignal
				})
		});
		return data;
	}
};
