import { CalendarDate } from '@internationalized/date';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { weekDays } from './calendar-days.ts';
import type { CalendarView } from './calendar-view.ts';
import CompactCalendar from './compact-calendar.svelte';

it('resets an interrupted swipe and lets a keyboard click select the day', () => {
	const date = new CalendarDate(2026, 9, 6);
	const days = weekDays(date, 0, date);
	const onselect = vi.fn();
	const onpage = vi.fn();
	const view: Partial<CalendarView> = { itemsOn: () => [], notesOn: () => [], canCreate: false };
	const { container } = render(CompactCalendar, {
		days,
		// SAFETY: an empty read-only agenda only asks for posts and notes.
		view: view as CalendarView,
		selected: days[0],
		tabStop: days[0].key,
		label: 'Week',
		onselect,
		onpage,
		onkeydown: vi.fn()
	});
	const day = container.querySelector<HTMLButtonElement>('[data-calendar-date]')!;
	const dates = day.parentElement!;
	vi.spyOn(dates, 'setPointerCapture').mockImplementation(() => {});
	const swipe = (type: string, clientX: number) =>
		dates.dispatchEvent(
			new PointerEvent(type, {
				pointerType: 'touch',
				pointerId: 7,
				isPrimary: true,
				clientX,
				bubbles: true
			})
		);
	swipe('pointerdown', 200);
	swipe('pointermove', 100);
	expect(dates.style.transform).toContain('-100px');
	window.dispatchEvent(new Event('blur'));
	expect(dates.style.transform).toBe('');
	swipe('pointerup', 100);
	expect(onpage).not.toHaveBeenCalled();
	day.click();
	expect(onselect).toHaveBeenCalledOnce();
});
