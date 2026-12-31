import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import Fixture from './submenu.fixture.svelte';
import '../../routes/layout.css';

const row = (name: string) => page.getByRole('menuitem', { name });

/** Whether the pointer would land on the row: a menu that clips it leaves it in the page, unseen. */
function onTop(name: string) {
	const element = row(name).query();
	if (!element) return false;
	const { x, y, width, height } = element.getBoundingClientRect();
	return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
}

const menus = [
	{ kind: 'dropdown', open: () => page.getByText('Dropdown').click() },
	{ kind: 'menu bar', open: () => page.getByText('Menu bar').click() },
	{ kind: 'context menu', open: () => page.getByText('Right click').click({ button: 'right' }) }
];

describe.each(menus)('a submenu of a $kind', ({ kind, open }) => {
	const onChoose = vi.fn();
	beforeEach(async () => {
		onChoose.mockClear();
		await page.viewport(900, 600);
		await render(Fixture, { onChoose });
		await open();
	});

	it('opens in full view on hover and runs what is chosen', async () => {
		const topMenu = row('Arrange').element().closest<HTMLElement>('[role="menu"]');
		expect(topMenu).not.toBeNull();
		await expect
			.poll(() => {
				const maxHeight = getComputedStyle(topMenu!).maxHeight;
				const parsed = Number.parseFloat(maxHeight);
				return maxHeight !== 'none' && parsed > 0 && parsed <= 600;
			})
			.toBe(true);

		await row('Arrange').hover();
		await expect.poll(() => onTop('Bring forward')).toBe(true);
		const subMenu = row('Bring forward').element().closest<HTMLElement>('[role="menu"]');
		expect(subMenu).not.toBeNull();
		expect(subMenu).not.toBe(topMenu);
		await expect
			.poll(() => {
				const maxHeight = getComputedStyle(subMenu!).maxHeight;
				const parsed = Number.parseFloat(maxHeight);
				return maxHeight !== 'none' && parsed > 0 && parsed <= 600;
			})
			.toBe(true);

		await row('Bring forward').click();
		expect(onChoose).toHaveBeenCalledOnce();
		await expect.element(row('Arrange')).not.toBeInTheDocument();
		if (kind === 'menu bar') await expect.element(row('Menu bar')).toHaveFocus();
	});

	it('opens from the keyboard and gives the row back its focus', async () => {
		await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('menu');
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}');
		await expect.element(row('Bring forward')).toHaveFocus();
		expect(onTop('Bring forward') && onTop('Copy')).toBe(true);
		await userEvent.keyboard('{ArrowLeft}');
		await expect.element(row('Arrange')).toHaveFocus();
		await expect.element(row('Bring forward')).not.toBeInTheDocument();
	});

	it('still opens after the menu closed while the pointer came back from it', async () => {
		await row('Arrange').hover();
		await expect.poll(() => onTop('Bring forward')).toBe(true);
		await row('Bring forward').hover();
		await row('Copy').hover();
		await row('Arrange').hover();
		await userEvent.keyboard('{Escape}{Escape}');
		await expect.element(row('Arrange')).not.toBeInTheDocument();
		await open();
		await row('Arrange').hover();
		await expect.poll(() => onTop('Bring forward')).toBe(true);
	});
});
