import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import { ImageEditorBackgroundRemoval } from '#lib/image-editor/background-removal.ts';
import BackgroundRemover from './BackgroundRemover.svelte';
import UtmLinkBuilder from './UtmLinkBuilder.svelte';

afterEach(() => vi.restoreAllMocks());

it('only confirms the latest clipboard write and offers a fallback on failure', async () => {
	const first = Promise.withResolvers<void>();
	const write = vi
		.spyOn(navigator.clipboard, 'writeText')
		.mockReturnValueOnce(first.promise)
		.mockRejectedValueOnce(new Error('denied'))
		.mockResolvedValue(undefined);
	const screen = await render(UtmLinkBuilder);
	await screen.getByLabelText('Page link').fill('https://example.com');
	await screen.getByLabelText('Source', { exact: true }).fill('social');
	await screen.getByLabelText('Campaign', { exact: true }).fill('launch');
	const copy = screen.getByRole('button', { name: 'Copy link' });
	await copy.click();
	await expect.element(copy).toBeVisible();
	await copy.click();
	first.resolve();
	await tick();
	await expect.element(screen.getByRole('alert')).toHaveTextContent(/copy/i);
	await copy.click();
	await expect.element(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
	await screen.getByLabelText('Campaign', { exact: true }).fill('next');
	await expect.element(copy).toBeVisible();
	expect(write).toHaveBeenCalledTimes(3);
});

it('can restart cancelled removal with the same file', async () => {
	const remove = vi
		.spyOn(ImageEditorBackgroundRemoval.prototype, 'remove')
		.mockImplementation(() => new Promise(() => {}));
	const screen = await render(BackgroundRemover);
	const blob = await new Promise<Blob | null>((resolve) =>
		document.createElement('canvas').toBlob(resolve)
	);
	await screen
		.getByLabelText('Choose an image')
		.upload(new File([blob!], 'sample.png', { type: 'image/png' }));
	await screen.getByRole('button', { name: 'Cancel' }).click();
	await screen.getByRole('button', { name: 'Remove background' }).click({ timeout: 1500 });
	expect(remove).toHaveBeenCalledTimes(2);
});
