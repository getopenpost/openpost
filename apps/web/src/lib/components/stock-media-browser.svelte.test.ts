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

it('does not download an item resolved after the stock panel closes', async () => {
	const asset = {
		provider: 'pexels',
		external_id: 'mountain',
		title: 'Mountains',
		kind: 'photo',
		width: 1024,
		height: 768,
		creator_name: 'Alex',
		creator_url: '',
		attribution_text: '',
		license_name: '',
		license_url: '',
		provider_url: '',
		source_url: '',
		thumbnail_url: ''
	};
	const pending = Promise.withResolvers<
		typeof asset & { download_url: string; mime_type: string }
	>();
	const onSelect = vi.fn();
	const panel = await render(StockMediaBrowser, {
		onSelect,
		services: {
			listProviders: async () => [provider],
			search: async () => ({ ...emptyPage, items: [asset], total: 1 }),
			resolve: () => pending.promise
		}
	});
	await page.getByRole('textbox', { name: 'Search stock media' }).fill('mountains');
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Use', exact: true }).click();
	await panel.unmount();
	const download = vi.spyOn(window, 'fetch');
	try {
		const url = 'data:image/jpeg;base64,QQ==';
		pending.resolve({ ...asset, download_url: url, mime_type: 'image/jpeg' });
		await pending.promise;
		expect(download).not.toHaveBeenCalledWith(url, expect.anything());
		expect(onSelect).not.toHaveBeenCalled();
	} finally {
		download.mockRestore();
	}
});
