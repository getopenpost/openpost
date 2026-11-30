import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Fixture from './tool-family-button.fixture.svelte';
import '../../../routes/layout.css';

it('selects the tool, then opens its variants from a click on the active tool or a right-click', async () => {
	const onselect = vi.fn();
	const screen = await render(Fixture, { onselect });
	const button = screen.getByRole('button', { name: 'Brush' });

	await button.click();
	expect(onselect).toHaveBeenLastCalledWith('brush');
	await expect.element(screen.getByRole('menuitem', { name: 'Pencil' })).not.toBeInTheDocument();

	await button.click();
	await screen.getByRole('menuitem', { name: 'Pencil' }).click();
	expect(onselect).toHaveBeenLastCalledWith('pencil');

	await button.click({ button: 'right' });
	await expect.element(screen.getByRole('menuitem', { name: 'Pencil' })).toBeVisible();
});
