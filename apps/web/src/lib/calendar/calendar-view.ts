import type { ScratchpadItem } from '@openpost/query-catalog';
import type { CalendarDay } from './calendar-days.ts';
import type { CalendarDrag, MoveTarget } from './calendar-drag.svelte.ts';
import type { CalendarItem } from './calendar-item.ts';

/** What every calendar surface needs to show a day and act on it. The page owns the answers. */
export interface CalendarView {
	readonly timeZone: string;
	readonly nowMinutes: number;
	readonly canCreate: boolean;
	readonly drag: CalendarDrag;
	/** The place held open for whatever is being moved, a sidebar draft included. */
	readonly target: MoveTarget | null;
	itemsOn: (day: string) => readonly CalendarItem[];
	notesOn: (day: string) => readonly ScratchpadItem[];
	noteTitle: (note: ScratchpadItem) => string;
	/** Posting times of a day that nothing holds yet, as "HH:MM". */
	slotsOn: (day: CalendarDay) => readonly string[];
	time: (item: CalendarItem) => string;
	describe: (item: CalendarItem) => string;
	workspaceColor: (item: CalendarItem) => string;
	saving: (item: CalendarItem) => boolean;
	open: (item: CalendarItem) => void;
	create: (day: CalendarDay, time?: string) => void;
	/** Offers what can go into a free posting time. */
	fill: (day: CalendarDay, time: string, anchor: HTMLElement) => void;
	openDay: (day: CalendarDay, anchor: HTMLElement) => void;
}

export interface Ghost {
	key: 'ghost';
	minutes: number;
	target: MoveTarget;
}

/** A day's posts with the held place where the moved post would land. */
export function dayEntries(view: CalendarView, day: string): (CalendarItem | Ghost)[] {
	const entries: (CalendarItem | Ghost)[] = [...view.itemsOn(day)];
	const { target } = view;
	if (target?.day.key !== day) return entries;
	const ghost: Ghost = { key: 'ghost', minutes: target.minutes, target };
	const at = entries.findIndex((entry) => entry.minutes > target.minutes);
	entries.splice(at === -1 ? entries.length : at, 0, ghost);
	return entries;
}

export function isGhost(entry: CalendarItem | Ghost): entry is Ghost {
	return entry.key === 'ghost';
}
