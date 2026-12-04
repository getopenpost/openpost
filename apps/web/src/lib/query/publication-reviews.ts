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
	}
};
