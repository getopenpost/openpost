import { expect, it } from 'vitest';
import type { Notification } from '#lib/stores/notifications.svelte.ts';
import { groupNotificationsByDay } from './notification-groups.ts';
import { notificationHref } from './notification-presentation.ts';

// SAFETY: grouping and links read only the fields set here.
const notification = (id: string, created: Date, fields: Partial<Notification> = {}) =>
	({ id, created_at: created.toISOString(), href: '', actions: [], ...fields }) as Notification;

it('groups by calendar day rather than by hours passed', () => {
	const now = new Date(2026, 11, 23, 1, 0);
	const days = groupNotificationsByDay(
		[
			notification('now', new Date(2026, 11, 23, 0, 30)),
			notification('late', new Date(2026, 11, 22, 23, 50)),
			notification('early', new Date(2026, 11, 22, 0, 10)),
			notification('older', new Date(2026, 11, 21, 23, 59))
		],
		now
	);
	expect(days.map((day) => day.items.map((item) => item.id))).toEqual([
		['now'],
		['late', 'early'],
		['older']
	]);
	expect(days.slice(0, 2).map((day) => day.label)).toEqual(['Today', 'Yesterday']);
});

it('opens a notification through its link action and never leaves the app', () => {
	const at = new Date();
	const action = { label: 'Open', href: '/publications/1' };
	expect(notificationHref(notification('a', at, { actions: [action] }))).toBe('/publications/1');
	expect(notificationHref(notification('b', at, { href: '//evil.example' }))).toBeUndefined();
});
