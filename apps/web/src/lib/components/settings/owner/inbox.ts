import type { FieldOption } from '@openpost/ui/components/select';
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

export function statusOption(value: Filter | Person['status']): FieldOption {
	const icon = {
		all: 'filter',
		customers: 'users',
		reminders: 'notification',
		needs_reply: 'reply',
		waiting: 'time',
		resolved: 'check',
		none: 'inbox'
	} as const;
	return { value, label: statusLabel(value), icon: icon[value] };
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

export function priorityOptions() {
	return [
		{ value: 'urgent', icon: 'notification', tone: 'danger', label: priorityLabel('urgent') },
		{ value: 'high', icon: 'arrow-up', tone: 'warning', label: priorityLabel('high') },
		{ value: 'normal', icon: 'remove', label: priorityLabel('normal') },
		{ value: 'low', icon: 'arrow-down', label: priorityLabel('low') }
	] as const;
}
