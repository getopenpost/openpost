import type { PeopleQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

export const peopleQueryAPI: PeopleQueryAPI = {
	async person(workspaceId, source, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.people_history_failed(),
			request: (requestSignal) =>
				client.GET('/people/person', {
					params: {
						query: {
							workspace_id: workspaceId,
							...('itemId' in source
								? { item_id: source.itemId }
								: { conversation_id: source.conversationId })
						}
					},
					signal: requestSignal
				})
		});
		return data.person ?? null;
	},
	async history(workspaceId, personId, cursor, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.people_history_failed(),
			request: (requestSignal) =>
				client.GET('/people/{person_id}/history', {
					params: {
						path: { person_id: personId },
						query: { workspace_id: workspaceId, cursor: cursor || undefined }
					},
					signal: requestSignal
				})
		});
		return data;
	},
	async regulars(workspaceId, days, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.people_regulars_failed(),
			request: (requestSignal) =>
				client.GET('/people/regulars', {
					params: { query: { workspace_id: workspaceId, days } },
					signal: requestSignal
				})
		});
		return data.items;
	}
};
