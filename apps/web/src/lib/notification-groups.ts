import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import type { Notification } from '#lib/stores/notifications.svelte.ts';

/** One row: a notification and the earlier ones it stands for, newest first. */
export interface NotificationStack {
	id: string;
	newest: Notification;
	all: Notification[];
}

export interface NotificationDay {
	key: string;
	label: string;
	items: NotificationStack[];
}

/**
 * Notifications under the local day they arrived, in the order given. Replies to one
 * post, or messages in one conversation, share a row for that day.
 */
export function groupNotificationsByDay(
	notifications: readonly Notification[],
	now = new Date()
): NotificationDay[] {
	const days = new Map<string, NotificationDay>();
	for (const notification of notifications) {
		const { key, label } = describeDay(new Date(notification.created_at), now);
		const day = days.get(key);
		const stack = { id: notification.id, newest: notification, all: [notification] };
		if (!day) {
			days.set(key, { key, label, items: [stack] });
			continue;
		}
		const topic = stackTopic(notification);
		const same = topic && day.items.find(({ newest }) => stackTopic(newest) === topic);
		if (same) same.all.push(notification);
		else day.items.push(stack);
	}
	return [...days.values()];
}

/** What may share a row, or '' when a notification stands alone. Read and unread never mix. */
function stackTopic({ type, subject, href, read_at }: Notification): string {
	const read = read_at ? 'read' : 'unread';
	if (type === 'new_engagement' && subject?.kind === 'comment' && subject.post_id) {
		return `${read}:post:${subject.post_id}`;
	}
	return type === 'new_message' && subject?.kind === 'message' ? `${read}:${href}` : '';
}

function describeDay(date: Date, now: Date): Omit<NotificationDay, 'items'> {
	if (Number.isNaN(date.getTime())) return { key: 'unknown', label: m.common_notifications() };
	const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
	const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
	const age = Math.round((today - day) / 86_400_000);
	if (age === 0) return { key: 'today', label: m.common_today() };
	if (age === 1) return { key: 'yesterday', label: m.notifications_group_yesterday() };
	return {
		key: `date-${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
		label: new Intl.DateTimeFormat(getLocaleTag(), {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
		}).format(date)
	};
}
