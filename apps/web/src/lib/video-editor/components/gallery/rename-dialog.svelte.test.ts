import { page } from 'vitest/browser';
import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import RenameDialog from './rename-dialog.svelte';

test('opens on the current name each time a gallery asks for it', async () => {
	const onrename = vi.fn();
	const screen = await render(RenameDialog, { open: false, name: 'kiln.mp4', onrename });
	const name = page.getByRole('textbox');

	await screen.rerender({ open: true, name: 'kiln.mp4', onrename });
	await expect.element(name).toHaveValue('kiln.mp4');
	await name.fill('glaze.mp4');
	await page.getByRole('button', { name: 'Save' }).click();
	expect(onrename).toHaveBeenCalledWith('glaze.mp4');
	await expect.element(name).not.toBeInTheDocument();

	await screen.rerender({ open: true, name: 'glaze.mp4', onrename });
	await expect.element(name).toHaveValue('glaze.mp4');
});
