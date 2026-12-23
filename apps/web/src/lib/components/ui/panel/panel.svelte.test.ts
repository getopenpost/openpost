import { tick } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import Fixture from '@openpost/ui/components/panel/behaviour.fixture.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	document.documentElement.dir = '';
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const part = (slot: string) => document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
const panel = () => part('panel-content')!;
const shift = () => new DOMMatrix(getComputedStyle(panel()).transform).m42;

async function openPanel(props: Parameters<typeof render<typeof Fixture>>[1] = {}) {
	await render(Fixture, props);
	await page.getByRole('button', { name: 'Edit link' }).click();
	await expect.element(page.getByRole('dialog', { name: 'Winter glazes' })).toBeVisible();
	await Promise.all(
		panel()
			.getAnimations()
			.map((animation) => animation.finished)
	);
}

/** Drags the header down in steps. The pause before letting go decides whether it is a flick. */
async function dragHeader(distance: number, { hold }: { hold: number }) {
	const header = part('panel-header')!;
	const send = (type: string, y: number) =>
		header.dispatchEvent(
			new PointerEvent(type, {
				pointerId: 1,
				isPrimary: true,
				pointerType: 'touch',
				button: type === 'pointermove' ? -1 : 0,
				clientX: 120,
				clientY: y,
				bubbles: true
			})
		);
	send('pointerdown', 100);
	send('pointermove', 105);
	for (let step = 1; step <= 5; step += 1) {
		await wait(12);
		send('pointermove', 105 + (distance * step) / 5);
	}
	const held = shift();
	await wait(hold);
	send('pointerup', 105 + distance);
	return held;
}

function touch(target: Element, type: string, y: number) {
	const point = new Touch({ identifier: 1, target, clientX: 120, clientY: y });
	const event = new TouchEvent(type, {
		touches: type === 'touchend' ? [] : [point],
		changedTouches: [point],
		bubbles: true,
		cancelable: true
	});
	target.dispatchEvent(event);
	return event;
}

it('follows the finger exactly and returns when it was not pulled far', async () => {
	await page.viewport(390, 780);
	await openPanel();
	expect(await dragHeader(40, { hold: 140 })).toBeCloseTo(40, 0);
	await expect.poll(shift).toBe(0);
	await expect.element(page.getByRole('dialog')).toBeVisible();
});

it('closes on a short flick and on a long slow pull', async () => {
	await page.viewport(390, 780);
	await openPanel();
	await dragHeader(80, { hold: 0 });
	await expect.poll(() => part('panel-content')).toBeNull();

	await page.getByRole('button', { name: 'Edit link' }).click();
	await expect.element(page.getByRole('dialog')).toBeVisible();
	await Promise.all(
		panel()
			.getAnimations()
			.map((animation) => animation.finished)
	);
	await dragHeader(panel().offsetHeight * 0.6, { hold: 140 });
	await expect.poll(() => part('panel-content')).toBeNull();
});

it('leaves a scrolled body to the browser and drags from its top', async () => {
	await page.viewport(390, 780);
	await openPanel({ rows: 30 });
	const scroller = part('panel-scroll')!;
	const row = page.getByText('Row 4', { exact: true }).element();

	scroller.scrollTop = 80;
	touch(row, 'touchstart', 300);
	expect(touch(row, 'touchmove', 360).defaultPrevented).toBe(false);
	touch(row, 'touchend', 360);
	expect(shift()).toBe(0);

	scroller.scrollTop = 0;
	touch(row, 'touchstart', 300);
	expect(touch(row, 'touchmove', 310).defaultPrevented).toBe(true);
	touch(row, 'touchmove', 350);
	expect(shift()).toBeCloseTo(40, 0);
	await wait(140);
	touch(row, 'touchend', 350);
	await expect.poll(shift).toBe(0);
});

it('asks before Escape, a drag or a close button closes it', async () => {
	await page.viewport(390, 780);
	const onBeforeClose = vi.fn<() => boolean | Promise<boolean>>(() => false);
	await openPanel({ onBeforeClose });

	await userEvent.keyboard('{Escape}');
	await page.getByRole('button', { name: 'Cancel' }).click();
	await dragHeader(80, { hold: 0 });
	expect(onBeforeClose).toHaveBeenCalledTimes(3);
	await expect.poll(shift).toBe(0);
	await expect.element(page.getByRole('dialog')).toBeVisible();

	onBeforeClose.mockImplementation(() => Promise.resolve(true));
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => part('panel-content')).toBeNull();
});

it('starts in the first field on desktop and gives focus back to its trigger', async () => {
	await page.viewport(1280, 800);
	await openPanel();
	await expect.element(page.getByLabelText('Destination')).toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => part('panel-content')).toBeNull();
	await expect.element(page.getByRole('button', { name: 'Edit link' })).toHaveFocus();
});

it('still starts in the first field when a closing menu takes focus back for a moment', async () => {
	await page.viewport(1280, 800);
	await render(Fixture);
	const trigger = page.getByRole('button', { name: 'Edit link' }).element();
	trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	await tick();
	trigger.focus();
	await expect.element(page.getByLabelText('Destination')).toHaveFocus();
});

it('sits at the inline end beside the page and keeps its footer in view', async () => {
	await page.viewport(1280, 600);
	document.documentElement.dir = 'rtl';
	await openPanel({ rows: 30 });
	const box = panel().getBoundingClientRect();
	// On Linux and Windows a scrollbar takes its room from this side of the window.
	const edge = document.documentElement.getBoundingClientRect().left;
	expect(Math.round(box.left - edge)).toBe(12);
	expect(Math.round(box.width)).toBe(480);
	expect(Math.round(box.top)).toBe(12);
	const footer = part('panel-footer')!.getBoundingClientRect();
	expect(footer.bottom).toBeLessThanOrEqual(600 - 12);
	expect(part('panel-body')!.hasAttribute('data-below')).toBe(true);
});
