import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import { expect, it } from 'vitest';
import DiscordEmbedEditor from './discord-embed-editor.svelte';

it('keeps the embed form open while its only text is replaced', async () => {
	let screen: Awaited<ReturnType<typeof render>>;
	const props = {
		id: 'embed',
		value: '{"title":"Kiln"}',
		onChange: (value: string) => void screen.rerender({ ...props, value })
	};
	screen = await render(DiscordEmbedEditor, props);
	const title = page.getByRole('textbox', { name: 'Title' });
	await userEvent.clear(title);
	await expect.element(title).toBeVisible();
	await userEvent.type(title, 'Glaze');
	await expect.element(title).toHaveValue('Glaze');
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await expect.element(page.getByRole('button', { name: 'Add embed' })).toHaveFocus();
});
