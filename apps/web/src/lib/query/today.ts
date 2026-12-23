import type { TodayQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

export const todayQueryAPI: TodayQueryAPI = {
	async today(workspaceId, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.today_load_failed(),
			request: (requestSignal) =>
				client.GET('/today', {
					params: { query: { workspace_id: workspaceId } },
					signal: requestSignal
				})
		});
		return data;
	}
};
