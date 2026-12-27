import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { AnalyticsOverview } from '@openpost/query-catalog';
import BestPosts from './best-posts.svelte';
import '../layout.css';

type Content = NonNullable<AnalyticsOverview['content']>[number];

const outside = (id: string, views: number): Content => ({
	reference: { type: 'external', external_post_id: id },
	title: `Post ${id}`,
	excerpt: `Post ${id}`,
	external_url: `https://www.threads.net/@harbour/post/${id}`,
	platform: 'threads',
	content_profile: 'text',
	account_id: 'threads',
	username: 'harbour',
	published_at: '2026-12-20T10:00:00Z',
	status: 'ok',
	stale: false,
	engagement: 4,
	metrics: { views },
	metric_metadata: {},
	metric_availability: 'available',
	measurements: {},
	visibility: { value: views, metric: 'views', basis: 'content_views' }
});

it('lists posts made outside OpenPost by their own link and opens each on its own', async () => {
	await page.viewport(320, 700);
	// The page's own gutter, which the row menu reaches into.
	document.body.style.paddingInline = '1rem';
	render(BestPosts, {
		highlights: [],
		content: [outside('first', 120), outside('second', 80)],
		total: 2,
		posts: [],
		measure: 'visibility',
		suggested: [],
		timezone: 'UTC',
		canEdit: true,
		busy: '',
		loading: false,
		entries: () => [],
		hasMore: false,
		loadingMore: false,
		onmore: vi.fn(),
		onrepurpose: vi.fn(),
		formatValue: String
	});
	const link = page.getByRole('link', { name: 'Post first' });
	await expect.element(link).toHaveAttribute('href', 'https://www.threads.net/@harbour/post/first');
	await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
	expect(page.getByText('Outside OpenPost').elements()).toHaveLength(2);
	expect(page.getByRole('button', { name: 'Repurpose' }).elements()).toHaveLength(0);

	await page.getByRole('button', { name: 'Actions for Post first' }).click();
	await page.getByRole('menuitem', { name: 'Show account details' }).click();
	const rows = page.getByTestId('analytics-highlight');
	await expect.element(rows.nth(0).getByRole('definition')).toHaveTextContent('120');
	expect(rows.nth(1).getByRole('definition').elements()).toHaveLength(0);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	document.body.style.paddingInline = '';
});
