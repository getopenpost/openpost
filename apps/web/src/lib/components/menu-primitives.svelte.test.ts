import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import Fixture from './menu-primitives.fixture.svelte';
import '../../routes/layout.css';

async function openPostActions() {
	const onPublish = vi.fn();
	const onArchive = vi.fn();
	const screen = await render(Fixture, { onPublish, onArchive });
	await screen.getByRole('button', { name: 'Post actions' }).click();
	// Keys only reach the menu once its content has taken focus.
	await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('menu');
	return { screen, onPublish, onArchive };
}

it('shows a disabled item reason and keeps the item reachable without running it', async () => {
	const { screen, onPublish } = await openPostActions();
	const publish = screen.getByRole('menuitem', { name: /Publish now/ });
	await expect.element(publish).toHaveAttribute('aria-disabled', 'true');
	await expect.element(screen.getByText('Fix 2 issues to publish')).toBeVisible();
	await expect.element(publish).toHaveAccessibleDescription('Fix 2 issues to publish');

	await userEvent.keyboard('{ArrowDown}{ArrowDown}');
	await expect.element(publish).toHaveFocus();
	await userEvent.keyboard('{Enter}');
	expect(onPublish).not.toHaveBeenCalled();
	await expect.element(publish).toBeVisible();
});

it('jumps to an item by its first letter and returns focus to the trigger on Escape', async () => {
	const { screen } = await openPostActions();
	await userEvent.keyboard('{ArrowDown}');
	await userEvent.keyboard('l');
	await expect.element(screen.getByRole('menuitem', { name: 'Log out' })).toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.element(screen.getByRole('button', { name: 'Post actions' })).toHaveFocus();
});

it('returns focus to the menubar menu that was opened by pointer', async () => {
	const { screen } = await openPostActions();
	await userEvent.keyboard('{Escape}');
	await screen.getByRole('menuitem', { name: 'Edit' }).click();
	await expect.element(screen.getByRole('menuitem', { name: 'Undo' })).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
});
