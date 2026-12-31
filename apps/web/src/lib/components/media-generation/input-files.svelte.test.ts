import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import InputFiles from './input-files.svelte';

it('takes no other file while a frame is being saved, so a list never passes its limit', async () => {
	const frame = Promise.withResolvers<string>();
	const onchange = vi.fn();
	await render(InputFiles, {
		workspaceId: 'ws',
		input: { name: 'pictures', type: 'image', list: true, required: true, max: 3 },
		files: ['one', 'two'],
		captureFrame: () => frame.promise,
		onchange
	});
	const choose = page.getByRole('button', { name: 'Choose' });
	await expect.element(choose).toBeEnabled();
	await page.getByRole('button', { name: 'Use current frame' }).click();
	await expect.element(choose).toBeDisabled();
	frame.resolve('three');
	await expect.element(choose).toBeEnabled();
	expect(onchange).toHaveBeenCalledExactlyOnceWith(['one', 'two', 'three']);
});
