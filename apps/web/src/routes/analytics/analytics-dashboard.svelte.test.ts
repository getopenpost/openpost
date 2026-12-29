import { tick } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import type { AnalyticsOverview } from '@openpost/query-catalog';
import type { Workspace } from '#lib/api/client.ts';
import { analyticsQueryAPI } from '#lib/query/analytics.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { queryAPI } from '#lib/query/api.ts';
import AccountDailyReport from './account-daily-report.svelte';
import AnalyticsDashboard from './analytics-dashboard.svelte';
import '../layout.css';

const source = 'youtube_analytics_api';
const report: NonNullable<AnalyticsOverview['account_daily_report']> = {
	account_id: 'channel',
	platform: 'youtube',
	source,
	current_followers: 12345,
	metrics: [
		'report_views',
		'estimated_watch_time',
		'subscribers_gained',
		'subscribers_lost',
		'report_likes',
		'report_comments',
		'report_shares'
	].map((key) => ({
		key,
		source,
		unit: key === 'estimated_watch_time' ? 'milliseconds' : 'count'
	})),
	days: [
		{
			date: '2026-12-23',
			values: {
				report_views: 109,
				estimated_watch_time: 2700000,
				report_likes: 0,
				report_shares: 2
			}
		},
		{ date: '2026-12-24', values: { report_views: 0, estimated_watch_time: 0 } },
		{
			date: '2026-12-25',
			values: {
				report_views: 317,
				estimated_watch_time: 85200000,
				subscribers_gained: 19,
				subscribers_lost: 3,
				report_likes: 24,
				report_comments: 8
			}
		}
	]
};

afterEach(() => {
	vi.restoreAllMocks();
	workspaceCtx.currentWorkspace = null;
});

it('keeps recorded history filterable after the last account disconnects', async () => {
	await page.viewport(920, 820);
	// SAFETY: AnalyticsDashboard only needs the ID of this historical workspace.
	workspaceCtx.currentWorkspace = { id: 'history' } as Workspace;
	vi.spyOn(queryAPI, 'listSocialSets').mockResolvedValue([]);
	const missing = { value: 0, measured: 0 };
	const visibility = { value: 38, measured: 1 };
	const overview: Partial<AnalyticsOverview> = {
		accounts: [],
		content: [],
		content_total: 0,
		summary: {
			visibility,
			followers: missing,
			engagement: missing,
			views: missing,
			impressions: missing,
			reach: missing,
			published: 1,
			follower_scope: 'account_wide'
		},
		performance: [
			{
				account_id: 'old',
				username: 'rosa',
				platform: 'threads',
				status: 'inactive',
				published: 1,
				publication_count: 1,
				visibility,
				engagement: missing
			}
		],
		period_totals: { visibility: { value: 38 }, engagement: { value: 0 } },
		trends: {
			visibility: [
				{
					date: '2026-12-25',
					value: 38,
					items: [{ account_id: 'old', key: 'old', label: 'rosa', platform: 'threads', value: 38 }]
				}
			],
			engagement: [],
			views: [],
			followers: []
		}
	};
	// SAFETY: This fixture includes the fields used for historical account totals.
	const read = vi
		.spyOn(analyticsQueryAPI, 'getAnalyticsOverview')
		.mockResolvedValue(overview as AnalyticsOverview);
	const screen = await render(
		AnalyticsDashboard,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	await expect.element(screen.getByTestId('analytics-tile-visibility')).toHaveTextContent('38');
	await screen.getByRole('button', { name: /Show only .*rosa.*Inactive/i }).click();
	await expect.poll(() => read.mock.calls.at(-1)?.[1].accountIds).toEqual(['old']);
	await expect.element(screen.getByTestId('composer-account-control')).toBeVisible();
	expect(screen.getByTestId('analytics-refresh').elements()).toHaveLength(0);
});

it('switches from combined measurements to one channel’s reported days and back', async () => {
	await page.viewport(1120, 900);
	// SAFETY: AnalyticsDashboard reads only workspaceCtx.currentWorkspace.id in this test fixture.
	workspaceCtx.currentWorkspace = { id: 'workspace' } as Workspace;
	const accounts: AnalyticsOverview['accounts'] = ['channel', 'studio'].map((id) => ({
		id,
		username: id,
		platform: id === 'channel' ? 'youtube' : 'threads',
		status: 'ok',
		account_supported: true,
		content_supported: true,
		follower_series: [],
		metric_metadata: {},
		metrics: {},
		missing_account_scopes: [],
		missing_content_scopes: [],
		stale: false
	}));
	const missing = { value: 0, measured: 0 };
	vi.spyOn(queryAPI, 'listSocialSets').mockResolvedValue([]);
	vi.spyOn(featureQueryAPI, 'listAccountFeatures').mockResolvedValue([]);
	const pending = Promise.withResolvers<void>();
	const read = vi
		.spyOn(analyticsQueryAPI, 'getAnalyticsOverview')
		.mockImplementation(async (_, { accountIds }): Promise<AnalyticsOverview> => {
			const single = accountIds.length === 1 && accountIds[0] === 'channel';
			if (single) await pending.promise;
			const overview: Partial<AnalyticsOverview> = {
				accounts,
				content: [],
				content_total: 0,
				summary: {
					visibility: { value: single ? 0 : 88, measured: single ? 0 : 1 },
					followers: missing,
					engagement: missing,
					views: missing,
					impressions: missing,
					reach: missing,
					published: 0,
					follower_scope: 'account_wide'
				},
				performance: accounts
					.filter(({ id }) => !single || id === 'channel')
					.map(({ id, username, platform, status }) => ({
						account_id: id,
						username,
						platform,
						status,
						published: 1,
						publication_count: 1,
						visibility: missing,
						engagement: missing
					})),
				account_daily_report: single ? report : undefined,
				period_totals: single
					? { visibility: { value: 0 }, engagement: { value: 0 } }
					: { visibility: { value: 88 }, engagement: { value: 0 } },
				trends: {
					visibility: single
						? []
						: [
								{
									date: '2026-12-25',
									value: 88,
									items: [
										{
											account_id: 'studio',
											key: 'studio',
											label: 'studio',
											platform: 'threads',
											value: 88
										}
									]
								}
							],
					engagement: [],
					views: [],
					followers: []
				}
			};
			// SAFETY: Fixture populates every Overview field read by AnalyticsDashboard and its children.
			return overview as AnalyticsOverview;
		});
	const screen = await render(
		AnalyticsDashboard,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	const combined = screen.getByTestId('analytics-tile-visibility');
	await expect.element(combined).toHaveTextContent('88');
	await screen.getByRole('button', { name: /Show only .*channel/i }).click();

	await expect.poll(() => read.mock.calls.at(-1)?.[1].accountIds).toEqual(['channel']);
	await expect.element(screen.getByTestId('composer-account-control')).toBeVisible();
	expect(combined.elements()).toHaveLength(0);
	pending.resolve();
	await expect.element(screen.getByText('12,345')).toBeVisible();
	const tabs = screen.getByRole('tab');
	expect(
		tabs
			.elements()
			.map((el) =>
				(el instanceof HTMLElement ? el.innerText : (el.textContent ?? ''))
					.replace(/\s/g, '')
					.replace(',2026', '')
			)
	).toEqual([
		'Views317Dec25',
		'Watchtime1,420minDec25',
		'Subscribersgained19Dec25',
		'Subscriberslost3Dec25',
		'Likes24Dec25',
		'Comments8Dec25',
		'Shares2Dec23'
	]);
	expect(screen.getByRole('button', { name: 'Share chart' }).elements()).toHaveLength(0);
	await tabs.first().click();
	await userEvent.keyboard('{ArrowRight}');
	await expect.element(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
	await expect.element(tabs.nth(1)).toHaveFocus();
	const chart = screen.getByRole('group', { name: 'Watch time' });
	const chartEl = chart.element();
	if (chartEl instanceof HTMLElement) chartEl.focus();
	await userEvent.keyboard('{Home}');
	await expect.element(tabs.nth(1)).toHaveTextContent('45 min');
	await expect.element(tabs.nth(4)).toHaveTextContent('0');
	await userEvent.keyboard('{ArrowRight}');
	await expect.element(tabs.nth(1)).toHaveTextContent('0 min');
	await expect.element(tabs.nth(4)).toHaveTextContent('-');
	await userEvent.keyboard('{Enter}');
	await tabs.nth(4).click();
	const rows = screen
		.getByTestId('analytics-performance-chart')
		.element()
		.querySelectorAll('tbody td');
	expect(Array.from(rows, (cell) => cell.textContent)).toEqual(['0', '-', '24']);
	await tabs.nth(1).click();
	const activeChartEl = chart.element();
	if (activeChartEl instanceof HTMLElement) activeChartEl.focus();
	await userEvent.keyboard('{Escape}');
	await expect.element(tabs.nth(1)).toHaveTextContent('1,420 min');
	const plot = chart.element();
	for (const type of ['pointerdown', 'pointerup', 'pointerleave']) {
		plot.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				pointerType: 'touch',
				clientX: plot.getBoundingClientRect().left + 120
			})
		);
		await tick();
	}
	await expect.element(tabs.nth(1)).toHaveTextContent('45 min');
	await chart.click({ position: { x: 500, y: 80 } });
	await chart.click({ position: { x: 120, y: 80 } });
	await tabs.nth(4).click();
	await expect.element(tabs.nth(4)).toHaveTextContent(/0\s*Dec 23/);
	await screen.getByTestId('composer-account-control').click();
	await page.getByTestId('composer-account-row').filter({ hasText: 'studio' }).click();
	await userEvent.keyboard('{Escape}');
	await expect.element(combined).toHaveTextContent('88');
	expect(screen.getByText('12,345').elements()).toHaveLength(0);
});

it('keeps a zero subscriber snapshot and provides a recovery link only for missing access', async () => {
	await page.viewport(320, 780);
	const empty = { ...report, current_followers: 0, days: [], metrics: [] };
	const screen = await render(AccountDailyReport, { report: empty, permissionRequired: true });
	await expect.element(screen.getByText('0')).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Manage accounts' }))
		.toHaveAttribute('href', '/settings?tab=accounts');
	await screen.rerender({ report: empty, permissionRequired: false });
	await expect
		.element(screen.getByText('No daily figures reported for this date range.'))
		.toBeVisible();
	expect(screen.getByRole('link').elements()).toHaveLength(0);
});

it('keeps the first and last of 365 days individually accessible on a phone', async () => {
	await page.viewport(320, 780);
	const days = Array.from({ length: 365 }, (_, i) => ({
		date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
		values: {
			report_views: i === 0 ? 37 : 100 + (i % 31),
			estimated_watch_time: i * 60000,
			report_likes: 2 + (i % 8),
			report_shares: 4 + (i % 3),
			report_comments: 3 + (i % 9),
			subscribers_gained: i % 7,
			subscribers_lost: i % 2
		}
	}));
	const screen = await render(AccountDailyReport, {
		report: { ...report, days },
		permissionRequired: false
	});
	const chart = screen.getByRole('group', { name: 'Views' });
	expect(
		screen.getByTestId('analytics-performance-chart').element().querySelectorAll('tbody tr')
	).toHaveLength(365);
	const phoneChartEl = chart.element();
	if (phoneChartEl instanceof HTMLElement) phoneChartEl.focus();
	await userEvent.keyboard('{Home}');
	await expect.element(screen.getByTestId('analytics-readout')).toHaveTextContent(/37\s*Jan 1/);
	await userEvent.keyboard('{End}');
	await expect.element(screen.getByTestId('analytics-readout')).toHaveTextContent(/123\s*Dec 31/);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await userEvent.keyboard('{Escape}');

	document.documentElement.dir = 'rtl';
	document.documentElement.classList.add('dark');
	document.documentElement.style.fontSize = '20px';
	try {
		await page.viewport(390, 800);
		await screen.getByRole('tab').first().click();
		await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowRight}');
		await expect.element(screen.getByRole('tab').nth(2)).toHaveFocus();
		const bounds = screen.getByRole('tab').nth(2).element().getBoundingClientRect();
		expect(bounds.left).toBeGreaterThanOrEqual(0);
		expect(bounds.right).toBeLessThanOrEqual(390);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	} finally {
		document.documentElement.removeAttribute('dir');
		document.documentElement.classList.remove('dark');
		document.documentElement.style.removeProperty('font-size');
	}
});
