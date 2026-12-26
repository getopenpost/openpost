import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import type { components } from '#lib/api/types.js';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import AISpend from './AISpend.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

it('drills into one user across time windows and keeps missing prices distinct from zero', async () => {
	await page.viewport(320, 800);
	const email = 'bartholomew.fitzgerald@northwind-industries-holdings.example.com';
	const requests: string[] = [];
	const get = vi
		.fn()
		.mockImplementation(
			async (
				path: string,
				options: { params: { query: { group: string; days: string; user_id?: string } } }
			) => {
				const { group, days, user_id } = options.params.query;
				requests.push([path, group, days, user_id].join('/'));
				const rows: components['schemas']['SpendRow'][] =
					group === 'user'
						? [
								{ label: email, user_id: 'id2', calls: 3, unpriced: 1, cost_microusd: 12501 },
								{ label: 'jo@example.com', user_id: 'id3', calls: 1, unpriced: 0, cost_microusd: 0 }
							]
						: [
								{ label: 'post_rewrite', calls: 2, unpriced: 0, cost_microusd: 12501 },
								{ label: 'alt_text', calls: 1, unpriced: 1, cost_microusd: 0 }
							];
				if (!user_id && group === 'feature')
					rows.push({ label: 'image_assistant', calls: 1, unpriced: 0, cost_microusd: 0 });
				return {
					response: new Response(),
					data: {
						calls: user_id ? 3 : 4,
						unpriced: 1,
						cost_microusd: 12501,
						groups: rows.length,
						rows
					}
				};
			}
		);
	vi.spyOn(client, 'GET').mockImplementation(get);
	render(
		AISpend,
		{ userID: 'operator' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.element(page.getByText('Image assistant')).toBeVisible();
	await expect.element(page.getByText('-', { exact: true })).toBeVisible();
	await expect.element(page.getByText('$0.00', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Breakdown' }).click();
	await page.getByRole('option', { name: 'User', exact: true }).click();
	await expect.element(page.getByRole('button', { name: email })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await page.viewport(390, 844);
	document.documentElement.classList.add('dark');
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '130%';
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	document.documentElement.removeAttribute('dir');
	document.documentElement.style.fontSize = '';
	document.documentElement.classList.remove('dark');
	await page.getByRole('button', { name: email }).click();
	await expect.element(page.getByText('Alt text', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Image assistant')).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Time window' }).click();
	await page.getByRole('option', { name: 'Today' }).click();
	await vi.waitFor(() => expect(requests.at(-1)).toEqual('/admin/ai-spend/feature/1/id2'));
	await page.viewport(850, 700);
	await expect.element(page.getByRole('button', { name: 'All users' })).toBeVisible();
	await page.getByRole('button', { name: 'All users' }).click();
	await vi.waitFor(() => expect(requests.at(-1)).toEqual('/admin/ai-spend/user/1/'));
});
