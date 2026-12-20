import { expect, it } from 'vitest';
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
