import { m } from '#lib/paraglide/messages.js';
import type { NotificationQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createNotificationQueryAPI(transport: QueryTransport): NotificationQueryAPI {
	return {
		async listNotifications(workspaceId, limit, cursor, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_notifications(),
				request: (requestSignal) =>
					transport.GET('/notifications', {
						params: {
							query: {
								workspace_id: workspaceId,
								limit,
								cursor: cursor || undefined
							}
						},
						signal: requestSignal
					})
			});
			return data;
		},
		async getNotificationPreferences(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_notifications(),
				request: (requestSignal) =>
					transport.GET('/notifications/preferences', { signal: requestSignal })
			});
			return data;
		},
		async getQueueReminderSettings(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_notifications(),
				request: (requestSignal) =>
					transport.GET('/notifications/queue-reminders/{workspace_id}', {
						params: { path: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const notificationQueryAPI = createNotificationQueryAPI(client);
