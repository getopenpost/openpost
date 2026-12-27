import { m } from '#lib/paraglide/messages.js';

import type { Filter, Person, Priority, Thread } from '#lib/query/owner-inbox.ts';
export type { Filter, Priority, Change } from '#lib/query/owner-inbox.ts';
export const priorities = ['urgent', 'high', 'normal', 'low'] as const;
export const statuses = ['needs_reply', 'waiting', 'resolved'] as const;

export function priorityLabel(value: Priority) {
	switch (value) {
		case 'urgent':
			return m.owner_inbox_urgent();
		case 'high':
			return m.common_high();
		case 'normal':
			return m.owner_inbox_normal();
		case 'low':
			return m.owner_inbox_low();
	}
}
export function statusLabel(value: Person['status'] | Filter) {
	switch (value) {
		case 'all':
			return m.owner_inbox_all();
		case 'customers':
			return m.owner_inbox_pick();
		case 'reminders':
			return m.owner_inbox_reminders();
		case 'needs_reply':
			return m.engagement_triage_reply();
		case 'waiting':
			return m.common_waiting();
		case 'resolved':
			return m.owner_inbox_resolved();
		case 'none':
			return m.owner_inbox_none();
	}
}

export function timeline(pages: Thread[]) {
	const events = pages
		.slice()
		.reverse()
		.flatMap((page) => [
			...page.messages.map((item) => ({ kind: 'message' as const, item })),
			...page.notes.map((item) => ({ kind: 'note' as const, item }))
		]);
	return events.sort((a, b) => Date.parse(a.item.created_at) - Date.parse(b.item.created_at));
}
