import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import Fixture from './menu-primitives.fixture.svelte';
import SheetMenu from './ui/dropdown-menu/sheet-menu.fixture.svelte';
import '../../routes/layout.css';

async function openPostActions() {
	const onPublish = vi.fn();
	const onArchive = vi.fn();
	const onToggle = vi.fn();
	const screen = await render(Fixture, { onPublish, onArchive, onToggle });
	await screen.getByRole('button', { name: 'Post actions' }).click();
	// Keys only reach the menu once its content has taken focus.
	await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('menu');
	return { screen, onPublish, onArchive, onToggle };
}

it('keeps a disabled item reachable with its reason announced and on hover, not inline', async () => {
	const { screen, onPublish } = await openPostActions();
	const publish = screen.getByRole('menuitem', { name: /Publish now/ });
	await expect.element(publish).toHaveAttribute('aria-disabled', 'true');
	// The reason describes the row; it is not part of the row's name.
	await expect.element(publish).toHaveAccessibleName('Publish now');
	await expect.element(publish).toHaveAccessibleDescription('Fix 2 issues to publish');
	await expect.element(publish).not.toHaveAttribute('title');
	await expect.element(publish).toHaveAttribute('data-tooltip-trigger');
	// Menus stay calm: the reason is never a visible second line, only announced.
	const reason = screen.getByText('Fix 2 issues to publish').element();
	expect(reason.getBoundingClientRect().width).toBeLessThanOrEqual(1);

	await userEvent.keyboard('{ArrowDown}{ArrowDown}');
	await expect.element(publish).toHaveFocus();
	await expect.element(page.getByText('Fix 2 issues to publish').last()).toBeVisible();
	await userEvent.keyboard('{Enter}');
	expect(onPublish).not.toHaveBeenCalled();
	await expect.element(publish).toBeVisible();
});

it('gives a disabled toggle row the same announced, hover-only reason and keeps it unchecked', async () => {
	const { screen, onToggle } = await openPostActions();
	const toggle = screen.getByRole('menuitemcheckbox', { name: /Auto-publish/ });
	await expect.element(toggle).toHaveAttribute('aria-disabled', 'true');
	await expect.element(toggle).toHaveAccessibleName('Auto-publish');
	await expect.element(toggle).toHaveAccessibleDescription('Connect a channel first');
	await expect.element(toggle).not.toHaveAttribute('title');
	await expect.element(toggle).toHaveAttribute('data-tooltip-trigger');
	expect(
		screen.getByText('Connect a channel first').element().getBoundingClientRect().width
	).toBeLessThanOrEqual(1);

	await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
	await expect.element(toggle).toHaveFocus();
	await expect.element(page.getByText('Connect a channel first').last()).toBeVisible();
	await userEvent.keyboard('{Enter}');
	expect(onToggle).not.toHaveBeenCalled();
	await expect.element(toggle).toHaveAttribute('aria-checked', 'false');
});

it('returns focus to the menubar menu that was opened by pointer', async () => {
	const { screen } = await openPostActions();
	await userEvent.keyboard('{Escape}');
	await screen.getByRole('menuitem', { name: 'Edit' }).click();
	await expect.element(screen.getByRole('menuitem', { name: 'Undo' })).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
});

it('closes every menu kind when the outside press lands on a surface that keeps its pointer events', async () => {
	const screen = await render(Fixture, { onPublish: vi.fn(), onArchive: vi.fn() });
	const surface = screen.getByTestId('drag-surface');

	await screen.getByRole('button', { name: 'Post actions' }).click();
	await expect.element(screen.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
	await surface.click();
	await expect.element(screen.getByRole('menuitem', { name: 'Archive' })).not.toBeInTheDocument();

	await screen.getByText('Clip').click({ button: 'right' });
	await expect.element(screen.getByRole('menuitem', { name: 'Split' })).toBeVisible();
	await surface.click();
	await expect.element(screen.getByRole('menuitem', { name: 'Split' })).not.toBeInTheDocument();

	await screen.getByRole('menuitem', { name: 'File' }).click();
	await expect.element(screen.getByRole('menuitem', { name: 'Save' })).toBeVisible();
	await surface.click();
	await expect.element(screen.getByRole('menuitem', { name: 'Save' })).not.toBeInTheDocument();

	await screen.getByRole('button', { name: 'Color' }).click();
	await expect.element(screen.getByText('Swatches')).toBeVisible();
	await surface.click();
	await expect.element(screen.getByText('Swatches')).not.toBeInTheDocument();
});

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
