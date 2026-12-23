import { page } from 'vitest/browser';
import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import RenameDialog from './rename-dialog.svelte';

test('opens on the current name each time its page asks for it', async () => {
	const onConfirm = vi.fn();
	const props = { title: 'Rename media', description: '', label: 'File name', onConfirm };
	const screen = await render(RenameDialog, { ...props, open: false, initialValue: '' });

	await screen.rerender({ ...props, open: true, initialValue: 'cup.webp' });
	const name = page.getByRole('textbox', { name: 'File name' });
	await expect.element(name).toHaveValue('cup.webp');
	await name.fill('bowl.webp');
	await page.getByRole('button', { name: 'Save' }).click();
	expect(onConfirm).toHaveBeenCalledWith('bowl.webp');
	await expect.element(name).not.toBeInTheDocument();
});
