import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { StockSearchPage } from '#lib/stock-media.ts';
import StockMediaBrowser from './stock-media-browser.svelte';
import '../../routes/layout.css';

const provider = {
	key: 'pexels',
	name: 'Pexels',
	photos: true,
	videos: true,
	audio: false,
	attribution: '',
	provider_url: ''
};

const emptyPage: StockSearchPage = {
	provider: 'pexels',
	provider_url: '',
	page: 1,
	per_page: 10,
	total: 0,
	has_more: false,
	items: []
};

it.each(['query', 'provider', 'type'])(
	'allows a new search after changing the %s mid-request',
	async (field) => {
		const first = Promise.withResolvers<StockSearchPage>();
		const next = Promise.withResolvers<StockSearchPage>();
		const search = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
		await render(StockMediaBrowser, {
			onSelect: vi.fn(),
			services: {
				listProviders: async () => [provider, { ...provider, key: 'pixabay', name: 'Pixabay' }],
				search,
				resolve: vi.fn()
			}
		});

		const input = page.getByRole('textbox', { name: 'Search stock media' });
		const submit = page.getByRole('button', { name: 'Search', exact: true });
		await input.fill('coast');
		await submit.click();
		expect(submit.element()).toBeDisabled();
		if (field === 'query') {
			await input.fill('mountain');
		} else {
			await page.getByLabelText(field === 'type' ? 'Type' : 'Provider').click();
			await page.getByRole('option', { name: field === 'type' ? 'Videos' : /Pixabay/ }).click();
		}
		expect(submit.element()).toBeEnabled();
		await submit.click();
		first.reject(new Error('Old search failed'));
		await first.promise.catch(() => {});
		expect(submit.element()).toBeDisabled();
		expect(document.body.textContent).not.toContain('Old search failed');
		next.resolve(emptyPage);
		await expect.element(page.getByText('No stock items matched that search.')).toBeVisible();
		expect(submit.element()).toBeEnabled();
	}
);
