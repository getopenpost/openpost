import { m } from '#lib/paraglide/messages.js';
import type {
	AnalyticsQueryAPI,
	AnalyticsTopPostsQueryAPI,
	NormalizedAnalyticsFilters,
	PostResultsQueryAPI
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createAnalyticsQueryAPI(
	transport: QueryTransport
): AnalyticsQueryAPI & AnalyticsTopPostsQueryAPI & PostResultsQueryAPI {
	return {
		async getAnalyticsOverview(workspaceId, filters, cursor, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_analytics(),
				request: (requestSignal) =>
					transport.GET('/analytics', {
						params: { query: analyticsQuery(workspaceId, filters, cursor) },
						signal: requestSignal
					})
			});
			return data;
		},
		async getAnalyticsTopPosts(workspaceId, filters, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_analytics(),
				request: (requestSignal) =>
					transport.GET('/analytics/top-posts', {
						params: {
							query: {
								workspace_id: workspaceId,
								days: filters.days,
								from: filters.from || undefined,
								to: filters.to || undefined,
								account_ids: filters.accountIds?.join(',') || undefined,
								measure: filters.measure,
								step: filters.step
							}
						},
						signal: requestSignal
					})
			});
			return data;
		},
		async getPostResults(workspaceId, publicationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_analytics(),
				request: (requestSignal) =>
					transport.GET('/analytics/posts/{publication_id}', {
						params: {
							path: { publication_id: publicationId },
							query: { workspace_id: workspaceId }
						},
						signal: requestSignal
					})
			});
			return data.items;
		}
	};
}

function analyticsQuery(workspaceId: string, filters: NormalizedAnalyticsFilters, cursor: string) {
	return {
		workspace_id: workspaceId,
		days: filters.days,
		from: filters.from || undefined,
		to: filters.to || undefined,
		account_id: filters.accountId || undefined,
		account_ids: filters.accountIds.join(',') || undefined,
		sort: filters.sort,
		cursor: cursor || undefined,
		limit: filters.limit
	};
}

export const analyticsQueryAPI = createAnalyticsQueryAPI(client);
