import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import ProviderHealth from './ProviderHealth.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

it('filters networks, opens an incident, and clears old details when the window changes', async () => {
	await page.viewport(375, 812);
	const asOf = '2026-07-14T13:00:00Z';
	const base = {
		failed: 0,
		follow_up: 0,
		uncertain: 0,
		overdue: 0,
		reconnect: 0,
		last_success: null,
		incidents: []
	};
	const requests: string[] = [];
	const get = vi.fn();
	get.mockImplementation(
		async (path: string, options: { params: { query: { hours: string } } }) => {
			const hours = options.params.query.hours;
			requests.push(path + '?hours=' + hours);
			return {
				response: new Response(),
				data: {
					as_of: asOf,
					lanes: [],
					x_usage: null,
					networks: [
						{ ...base, provider: 'youtube', reconnect: 1 },
						{
							...base,
							provider: 'x',
							failed: hours === '24' ? 2 : 0,
							incidents:
								hours === '24'
									? [
											{
												kind: 'failed',
												code: 'x:credits_depleted',
												limit: 'credits',
												posts: 2,
												latest: '2026-07-14T08:00:00Z',
												publication_id: 'post-628',
												source: 'cli'
											}
										]
									: []
						}
					]
				}
			};
		}
	);
	vi.spyOn(client, 'GET').mockImplementation(get);
	render(
		ProviderHealth,
		{ userID: 'operator' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.element(page.getByRole('heading', { name: 'YouTube' })).toBeVisible();
	await page.getByRole('button', { name: 'Network' }).click();
	await page.getByRole('option', { name: 'X', exact: true }).click();
	await expect.element(page.getByRole('heading', { name: 'YouTube' })).not.toBeInTheDocument();
	await page.getByRole('link', { name: 'View incidents' }).click();
	await expect.element(page.getByText('Credits exhausted', { exact: false })).toBeVisible();
	await expect.element(page.getByText('post-628', { exact: false })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
	await page.getByRole('button', { name: 'Time window' }).click();
	await page.getByRole('option', { name: 'Last hour' }).click();
	await expect.element(page.getByRole('heading', { name: 'X', exact: true })).toBeVisible();
	await expect.element(page.getByText('post-628', { exact: false })).not.toBeInTheDocument();
	await expect.element(page.getByRole('link', { name: 'View incidents' })).not.toBeInTheDocument();
	expect(requests).toEqual(['/admin/provider-health?hours=24', '/admin/provider-health?hours=1']);
});
