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

const SUBMENU_AVAILABLE_HEIGHT_VAR = '--bits-menu-content-available-height';

function matchesAvailableHeight(element: HTMLElement, variable: string): boolean {
	const style = getComputedStyle(element);
	const available = Number.parseFloat(style.getPropertyValue(variable));
	const maxHeight = Number.parseFloat(style.maxHeight);
	return (
		Number.isFinite(available) &&
		available > 0 &&
		available < window.innerHeight &&
		Number.isFinite(maxHeight) &&
		Math.abs(maxHeight - available) <= 1
	);
}

const menus = [
	{
		kind: 'dropdown',
		availableHeightVar: '--bits-dropdown-menu-content-available-height',
		open: () => page.getByText('Dropdown').click()
	},
	{
		kind: 'menu bar',
		availableHeightVar: '--bits-menubar-content-available-height',
		open: () => page.getByText('Menu bar').click()
	},
	{
		kind: 'context menu',
		availableHeightVar: '--bits-context-menu-content-available-height',
		open: () => page.getByText('Right click').click({ button: 'right' })
	}
];

describe.each(menus)('a submenu of a $kind', ({ kind, availableHeightVar, open }) => {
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
		await expect.poll(() => matchesAvailableHeight(topMenu!, availableHeightVar)).toBe(true);

		await row('Arrange').hover();
		await expect.poll(() => onTop('Bring forward')).toBe(true);
		const subMenu = row('Bring forward').element().closest<HTMLElement>('[role="menu"]');
		expect(subMenu).not.toBeNull();
		expect(subMenu).not.toBe(topMenu);
		await expect
			.poll(() => matchesAvailableHeight(subMenu!, SUBMENU_AVAILABLE_HEIGHT_VAR))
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

describe.each(menus)('a tall submenu of a $kind', ({ availableHeightVar, open }) => {
	it('scrolls inside available viewport space near the viewport edge', async () => {
		await page.viewport(900, 360);
		await render(Fixture, { onChoose: vi.fn(), extraItems: 30, offsetClass: 'mt-32' });
		await open();

		const topMenu = row('Arrange').element().closest<HTMLElement>('[role="menu"]');
		expect(topMenu).not.toBeNull();
		await expect
			.poll(() => {
				const rect = topMenu!.getBoundingClientRect();
				return (
					matchesAvailableHeight(topMenu!, availableHeightVar) &&
					rect.top >= 0 &&
					rect.bottom <= window.innerHeight &&
					topMenu!.scrollHeight > topMenu!.clientHeight
				);
			})
			.toBe(true);

		await row('Arrange').hover();
		await expect.poll(() => onTop('Bring forward')).toBe(true);
		const subMenu = row('Bring forward').element().closest<HTMLElement>('[role="menu"]');
		expect(subMenu).not.toBeNull();
		expect(subMenu).not.toBe(topMenu);
		await expect
			.poll(() => {
				const rect = subMenu!.getBoundingClientRect();
				return (
					matchesAvailableHeight(subMenu!, SUBMENU_AVAILABLE_HEIGHT_VAR) &&
					rect.top >= 0 &&
					rect.bottom <= window.innerHeight &&
					subMenu!.scrollHeight > subMenu!.clientHeight
				);
			})
			.toBe(true);
	});
});
