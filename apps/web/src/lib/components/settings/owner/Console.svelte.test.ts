import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import Console from './Console.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
	document.documentElement.classList.remove('dark');
});
it('keeps test accounts accessible without counting them as paid and opens the correct directory filter', async () => {
	await page.viewport(950, 800);
	const overview = {
		// SAFETY: Names the type of a value that is set further down.
		alert_delivery: undefined as string | undefined,
		replies: 0,
		active: 0,
		trials: 1,
		canceled: 1,
		canceling: 0,
		test_accounts: 1,
		past_due: 0,
		monthly_usd: 0,
		unknown_prices: 0,
		attention: [
			{
				user_id: 'trial',
				name: 'Mariana Sousa',
				organization: 'Mariana Studio',
				reason: 'blocked',
				priority: 'high',
				since: new Date(Date.now() + 3600000).toISOString()
			}
		],
		signals: [
			{
				id: 'one',
				title: 'Unable to finish connecting an account',
				source: 'github',
				priority: 'high',
				impact: 1
			}
		],
		billing: [
			{ organization_id: 'one', reason: 'trialing' },
			{ organization_id: 'two', reason: 'canceled' }
		],
		activity: Array.from({ length: 14 }, (_, i) => ({
			date: '2026-12-' + (14 + i),
			signups: i === 3 || i === 11 ? 1 : 0,
			published: i % 3 === 0 ? 2 : 0,
			messages: 0
		})),
		ai: false
	};
	const get = vi.fn().mockImplementation(async (path: string) => ({
		response: new Response(),
		data: path.endsWith('/overview')
			? { ...overview }
			: {
					people: [
						{
							id: 'test',
							name: 'Test Customer',
							email: 'friend@example.com',
							test: true,
							admin: false,
							joined: new Date().toISOString()
						}
					],
					more: false
				}
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	const onNavigate = vi.fn();
	const { container, rerender } = render(
		Console,
		{ view: { tab: 'owner' }, onNavigate },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	container.style.padding = '16px';
	await expect.element(page.getByText('First post blocked', { exact: false })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Active subscriptions 0' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Active trials 1' })).toBeVisible();
	await page.getByRole('button', { name: 'Published posts 10' }).click();
	await expect
		.element(page.getByRole('button', { name: 'Published posts 10' }))
		.toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'Messages received 0' }).click();
	await expect.element(page.getByText('No activity in this period')).toBeVisible();
	overview.alert_delivery = 'rejected';
	await queryClient.invalidateQueries({ queryKey: ['owner', 'overview'] });
	await expect.element(page.getByRole('alert')).toBeVisible();
	await page.viewport(320, 840);
	document.documentElement.style.fontSize = '20px';
	document.documentElement.dir = 'rtl';
	document.documentElement.classList.add('dark');

	const detail = page.getByText('First post blocked', { exact: false }).element();
	expect(detail.scrollWidth).toBeLessThanOrEqual(detail.clientWidth + 1);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	overview.alert_delivery = undefined;
	await queryClient.invalidateQueries({ queryKey: ['owner', 'overview'] });
	await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Test accounts 1' }).click();
	expect(onNavigate).toHaveBeenCalledWith({ tab: 'owner-customers', filter: 'test' });
	await rerender({ view: onNavigate.mock.calls[0][0], onNavigate });
	await expect.element(page.getByText('friend@example.com')).toBeVisible();
	expect(get.mock.calls.at(-1)?.[1].params.query.filter).toBe('test');
});
