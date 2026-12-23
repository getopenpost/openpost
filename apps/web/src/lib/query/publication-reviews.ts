import { m } from '#lib/paraglide/messages.js';
import type { PublicationReviewQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

export const publicationReviewQueryAPI: PublicationReviewQueryAPI = {
	async list(_workspaceId, publicationId, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.load_failed_post_reviews(),
			request: (requestSignal) =>
				client.GET('/publications/{id}/reviews', {
					params: { path: { id: publicationId } },
					signal: requestSignal
				})
		});
		return data ?? [];
	},
	async inbox(workspaceId, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.review_inbox_load_failed(),
			request: (requestSignal) =>
				client.GET('/publication-reviews', {
					params: { query: { workspace_id: workspaceId } },
					signal: requestSignal
				})
		});
		return data ?? { items: [], has_more: false };
	},
	async links(workspaceId, publicationId, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.review_links_load_failed(),
			request: (requestSignal) =>
				client.GET('/review-links', {
					params: {
						query: { workspace_id: workspaceId, publication_id: publicationId || undefined }
					},
					signal: requestSignal
				})
		});
		return data ?? [];
	}
};
