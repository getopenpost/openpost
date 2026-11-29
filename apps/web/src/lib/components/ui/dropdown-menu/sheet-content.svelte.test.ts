import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import SheetMenu from './sheet-menu.fixture.svelte';
import '../../../../routes/layout.css';

function touch(target: Element, type: 'pointerdown' | 'pointerup') {
	target.dispatchEvent(
		new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', button: 0 })
	);
}

function tapClick(target: Element) {
	target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
}

// Touch opens a menu on pointerup. The sheet rises under the finger, so the same tap's click
// arrives on a row; it must not choose that row.
it('ignores the opening tap and accepts the next one', async () => {
	const onPick = vi.fn();
	render(SheetMenu, { onPick });
	const trigger = page.getByRole('button', { name: 'Open' }).element();
	touch(trigger, 'pointerdown');
	touch(trigger, 'pointerup');
	await expect.element(page.getByRole('menu')).toBeVisible();

	const first = page.getByRole('menuitem', { name: 'First' }).element();
	tapClick(first);
	expect(onPick).not.toHaveBeenCalled();
	await expect.element(page.getByRole('menu')).toBeVisible();

	touch(first, 'pointerdown');
	touch(first, 'pointerup');
	tapClick(first);
	expect(onPick).toHaveBeenCalledWith('first');
});

it('lays the menu along the bottom edge', async () => {
	render(SheetMenu, { onPick: () => {} });
	await page.getByRole('button', { name: 'Open' }).click();
	const menu = page.getByRole('menu').element();
	await Promise.all(menu.getAnimations().map((animation) => animation.finished));
	const box = menu.getBoundingClientRect();
	expect(Math.round(box.bottom)).toBe(window.innerHeight);
	expect(Math.round(box.width)).toBe(document.documentElement.clientWidth);
});
