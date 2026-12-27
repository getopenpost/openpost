import { m } from '#lib/paraglide/messages.js';
import type { FeedbackQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createFeedbackQueryAPI(transport: QueryTransport): FeedbackQueryAPI {
	return {
		async getFeedbackConfig(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.feedback_load_failed(),
				request: (requestSignal) => transport.GET('/feedback/config', { signal: requestSignal })
			});
			return data;
		},
		async getFounderUnread(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.feedback_load_failed(),
				request: (requestSignal) =>
					transport.GET('/feedback/conversation/unread', { signal: requestSignal })
			});
			return data;
		}
	};
}

export const feedbackQueryAPI = createFeedbackQueryAPI(client);
