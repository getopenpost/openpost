import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import type { Today, Week } from '@openpost/query-catalog';
import { queryAPI } from '#lib/query/api.ts';
import TodayWeek from '../../today/week.svelte';
import WeekBest from './week-best.svelte';
import '../../layout.css';

const url = 'https://www.threads.net/@harbour/post/reel';

afterEach(() => vi.restoreAllMocks());

it('shows a best post made outside OpenPost without asking for a stored post', async () => {
	await page.viewport(320, 700);
	const read = vi.spyOn(queryAPI, 'getPublication');
	const best: NonNullable<Week['best']> = {
		external_post_id: 'reel',
		external_url: url,
		platform: 'threads',
		title: 'Harbour at dawn',
		published_at: '2026-12-22T08:00:00Z',
		kind: 'views',
		gained: 90,
		total: 120
	};
	render(
		WeekBest,
		{ best, workspaceId: 'workspace', timeZone: 'UTC' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	await expect.element(page.getByText('Harbour at dawn')).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'View on Threads' }))
		.toHaveAttribute('href', url);
	expect(read).not.toHaveBeenCalled();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});

it('opens Today’s best post on its network when it was made outside OpenPost', async () => {
	// SAFETY: every other field of the week is a measure this page leaves out when it is absent.
	const week = {
		best: { external_post_id: 'reel', external_url: url, title: 'Harbour at dawn', reached: 90 }
	} as Today['week'];
	render(TodayWeek, { week });
	const link = page.getByRole('link', { name: /Harbour at dawn/ });
	await expect.element(link).toHaveAttribute('href', url);
	await expect.element(link).toHaveTextContent('Outside OpenPost');
});
