import { client } from '#lib/api/client.ts';
import { toUserMessage } from '#lib/errors.ts';
import { isSafeLocalNotificationHref } from '#lib/notification-presentation.ts';
import { m } from '#lib/paraglide/messages.js';
import type { Notification } from '#lib/stores/notifications.svelte.ts';
import { notificationInbox } from '#lib/stores/notifications.svelte.ts';

type NotificationAction = NonNullable<Notification['actions']>[number];

export type NotificationActionResult =
	| { kind: 'retried'; message: string }
	| { kind: 'open'; href: string }
	| { kind: 'failed'; message: string }
	| { kind: 'none' };

/**
 * Runs a notification's own action, shared by the bell and the full page so a
 * failed post can be retried from either. Navigation stays with the caller,
 * which marks the notification read before leaving.
 */
export async function runNotificationAction(
	workspaceId: string,
	notification: Notification,
	action: NotificationAction
): Promise<NotificationActionResult> {
	if (action.operation === 'retry_failed_publication' && action.target_id) {
		try {
			const { error, response } = await client.POST('/publications/{id}/retry-failed', {
				params: { path: { id: action.target_id } }
			});
			if (error) {
				return {
					kind: 'failed',
					message: toUserMessage(
						{ ...error, status: response.status },
						m.notifications_action_failed()
					)
				};
			}
		} catch (cause) {
			return { kind: 'failed', message: toUserMessage(cause, m.notifications_action_failed()) };
		}
		void notificationInbox.refresh(workspaceId, { background: true });
		return { kind: 'retried', message: m.notifications_retry_queued() };
	}
	const href = action.href ?? notification.href;
	return isSafeLocalNotificationHref(href) ? { kind: 'open', href } : { kind: 'none' };
}
