import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import { render } from 'vitest-browser-svelte';
import CreateWorkspaceDialog from './create-workspace-dialog.svelte';

it('keeps an overlong name editable and accepts 100 trimmed Unicode characters', async () => {
	const screen = await render(CreateWorkspaceDialog, { open: true });
	const name = screen.getByRole('textbox', { name: /Workspace name/ });
	const create = screen.getByRole('button', { name: /Create/ });
	const atLimit = 'A'.repeat(99) + '🌱';
	await name.fill(atLimit + 'B');
	await expect.element(create).toBeDisabled();
	await expect.element(name).toHaveValue(atLimit + 'B');
	await expect.element(name).toHaveAttribute('aria-invalid', 'true');

	await name.fill('   ');
	await expect.element(create).toBeDisabled();
	await expect.element(name).toHaveAccessibleDescription('Enter a workspace name.');

	await name.fill(` ${atLimit} `);
	await expect.element(name).not.toHaveAttribute('aria-invalid', 'true');
	await expect.element(create).toBeEnabled();
});

it('keeps both actions visible on a narrow phone with enlarged text', async () => {
	await page.viewport(320, 740);
	const root = document.documentElement;
	const size = root.style.fontSize;
	try {
		root.style.fontSize = '200%';
		const screen = await render(CreateWorkspaceDialog, { open: true });
		await screen.getByRole('textbox').fill('Acorn Studio');
		const dialog = screen.getByRole('dialog').element();
		await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
		const bounds = dialog.getBoundingClientRect();
		for (const action of screen.getByRole('button').elements()) {
			const box = action.getBoundingClientRect();
			expect(box.top).toBeGreaterThanOrEqual(bounds.top);
			expect(box.bottom).toBeLessThanOrEqual(bounds.bottom);
		}
	} finally {
		root.style.fontSize = size;
	}
});
