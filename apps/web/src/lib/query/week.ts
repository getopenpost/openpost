import type { WeekQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

export const weekQueryAPI: WeekQueryAPI = {
	async week(workspaceId, date, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.week_load_failed(),
			request: (requestSignal) =>
				client.GET('/analytics/week', {
					params: { query: { workspace_id: workspaceId, date: date || undefined } },
					signal: requestSignal
				})
		});
		return data;
	}
};
