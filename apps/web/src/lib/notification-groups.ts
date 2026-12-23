import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import type { Notification } from '#lib/stores/notifications.svelte.ts';

export interface NotificationDay {
	key: string;
	label: string;
	items: Notification[];
}

/** Notifications under the local day they arrived, in the order given. */
export function groupNotificationsByDay(
	notifications: readonly Notification[],
	now = new Date()
): NotificationDay[] {
	const days = new Map<string, NotificationDay>();
	for (const notification of notifications) {
		const { key, label } = describeDay(new Date(notification.created_at), now);
		const day = days.get(key);
		if (day) day.items.push(notification);
		else days.set(key, { key, label, items: [notification] });
	}
	return [...days.values()];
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
