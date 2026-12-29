import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import '../../routes/layout.css';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import LinkImportDialog from './link-import-dialog.svelte';
import LinkQRDialog from './link-qr-dialog.svelte';

afterEach(async () => {
	vi.restoreAllMocks();
	queryClient.clear();
	document.documentElement.dir = '';
	document.documentElement.style.fontSize = '';
	await page.viewport(1280, 800);
});

it('uses only the most recent CSV even when the previous file has the same name', async () => {
	await render(LinkImportDialog, {
		open: true,
		workspaceId: 'ws',
		library: {
			links: [],
			domains: [],
			default_domain: '',
			domain_limit: 0,
			can_administer: true,
			total: 0,
			used: 0,
			limit: 0,
			cname: ''
		}
	});
	const pending = Promise.withResolvers<string>();
	const choose = (file: File) => {
		const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
		const data = new DataTransfer();
		data.items.add(file);
		input.files = data.files;
		input.dispatchEvent(new Event('change', { bubbles: true }));
	};
	const first = new File([], 'links.csv');
	vi.spyOn(first, 'text').mockReturnValue(pending.promise);
	choose(first);
	choose(new File(['url\nhttps://studio.example/new'], 'links.csv'));
	await expect.element(page.getByText('studio.example/new')).toBeVisible();
	pending.resolve('url\nhttps://studio.example/old');
	await pending.promise;
	await tick();
	expect(document.body.textContent).toContain('studio.example/new');
	expect(document.body.textContent).not.toContain('studio.example/old');
});

it('cancels the download on close and fits long QR links at phone width', async () => {
	const qr = vi.fn();
	vi.spyOn(client, 'GET').mockImplementation(qr);
	const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
	const ready =
		'data:image/svg+xml,' +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" /></svg>'
		);
	const response = { data: { data_url: ready }, response: new Response() };
	const late = Promise.withResolvers<typeof response>();
	qr.mockResolvedValueOnce(response).mockReturnValueOnce(late.promise);
	const slug = 'campanha-de-lancamento-para-a-equipa-de-comunicacao';
	const screen = await render(LinkQRDialog, {
		open: true,
		workspaceId: 'ws',
		link: {
			id: '1',
			domain: 'go.studio.example',
			slug,
			short_url: 'https://go.studio.example/' + slug,
			title: 'Lançamento',
			destination: 'https://studio.example',
			campaign: '',
			status: 'active',
			created_at: '2026-12-01T00:00:00Z',
			tags: [],
			revision: 1,
			clicks: 0,
			locked: false
		}
	});
	const download = page.getByRole('button', { name: 'Download SVG' });
	await expect.element(download).toBeEnabled();
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '125%';
	await page.viewport(320, 700);
	expect(download.element().scrollWidth).toBeLessThanOrEqual(download.element().clientWidth + 1);
	const dialog = page.getByRole('dialog').element();
	const overflow = dialog.scrollWidth - dialog.clientWidth;
	await download.click();
	expect(qr).toHaveBeenCalledTimes(2);
	await screen.rerender({ open: false });
	late.resolve(response);
	await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(click).not.toHaveBeenCalled();
	expect(overflow).toBeLessThanOrEqual(1);
});
