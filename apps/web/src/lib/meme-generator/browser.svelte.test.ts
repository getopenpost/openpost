import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { tick } from 'svelte';
import '../../routes/layout.css';
import Browser from './browser.svelte';
import { memeGeneratorAPI } from './api.ts';
import type { MemeTemplateListResult } from './types.ts';

it('ignores a superseded catalog error and explains a current failure without raw details', async () => {
	const pending = Promise.withResolvers<MemeTemplateListResult>();
	const listTemplates = vi
		.fn(memeGeneratorAPI.listTemplates)
		.mockReturnValueOnce(pending.promise)
		.mockRejectedValueOnce(new Error('internal stack trace'));
	await render(Browser, {
		workspaceId: 'ws',
		api: { ...memeGeneratorAPI, listTemplates },
		onSelect: () => {}
	});
	const input = page.getByRole('textbox', { name: 'Search templates' });
	await input.fill('launch');
	input.element().closest('form')!.requestSubmit();
	await tick();
	expect(listTemplates).toHaveBeenCalledTimes(2);
	pending.reject(new Error('obsolete error'));
	await tick();
	expect(document.body.textContent).not.toContain('obsolete error');
	expect(document.body.textContent).not.toContain('internal stack trace');
	await expect
		.element(page.getByText(/could not load the built-in template catalog/))
		.toBeVisible();
});
