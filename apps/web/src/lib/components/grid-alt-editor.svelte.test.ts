import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import GridAltEditor from './grid-alt-editor.svelte';

it('confirms a successful alt save in place and clears that confirmation on edit', async () => {
	const value = 'A yellow tram in Lisbon.';
	const onCommit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	const screen = await render(GridAltEditor, {
		variant: 'panel',
		mediaId: 'tram',
		value,
		onChange: () => {},
		onCommit
	});
	const save = screen.getByRole('button', { name: 'Save alt text' });
	await save.click();
	await expect.element(save).toBeEnabled();
	await expect.element(screen.getByText('Alt text saved.')).not.toBeInTheDocument();

	await save.click();
	await screen.rerender({ savedValue: value });
	const status = screen.getByRole('status');
	await expect.element(status).toHaveTextContent('Alt text saved.');
	await screen.getByRole('textbox').fill('A tram in Estrela, Lisbon.');
	await expect.element(status).toHaveTextContent(/^$/);
});
