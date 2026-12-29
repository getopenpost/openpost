import { CalendarDate } from '@internationalized/date';
import { afterEach, expect, it, vi } from 'vitest';
import { weekDays } from './calendar-days.ts';
import { CalendarDrag } from './calendar-drag.svelte.ts';
import type { CalendarItem } from './calendar-item.ts';

const date = new CalendarDate(2026, 9, 6);
const target = {
	day: weekDays(date, 0, date)[0],
	minutes: 60,
	at: '2026-09-06T04:00:00Z',
	label: 'Sunday'
};
// SAFETY: dragging only reads movability and the key.
const item = { key: 'post', movable: true } as CalendarItem;
const button = document.createElement('button');
const drop = vi.fn();
const drag = new CalendarDrag({
	resolve: () => target,
	step: () => target,
	drop,
	chip: () => button,
	scroller: () => undefined
});

function pointer(type: string, pointerId = 1, pointerType = 'mouse') {
	button.dispatchEvent(
		new PointerEvent(type, {
			pointerId,
			pointerType,
			isPrimary: true,
			bubbles: true,
			clientX: type === 'pointerdown' ? 0 : 20
		})
	);
}

function start(pointerType = 'mouse') {
	document.body.append(button);
	button.onpointerdown = (event) => drag.press(event, item);
	pointer('pointerdown', 1, pointerType);
}

afterEach(() => {
	drag.destroy();
	button.remove();
	drop.mockClear();
	vi.useRealTimers();
});

it('ignores another finger cancelling and abandons the drop on lost capture', () => {
	start();
	pointer('pointermove');
	pointer('pointercancel', 2);
	expect(drag.item).toBe(item);
	pointer('lostpointercapture');
	pointer('pointerup');
	expect(drop).not.toHaveBeenCalled();
	expect(drag.item).toBeNull();
});

it('keeps keyboard activation available after window blur without a pointerup', () => {
	start();
	pointer('pointermove');
	window.dispatchEvent(new Event('blur'));
	expect(drag.item).toBeNull();
	const activate = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 });
	expect(button.dispatchEvent(activate)).toBe(true);
});

it('lets Escape cancel a pending long press before it lifts', () => {
	vi.useFakeTimers();
	start('touch');
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	vi.advanceTimersByTime(500);
	expect(drag.item).toBeNull();
});
