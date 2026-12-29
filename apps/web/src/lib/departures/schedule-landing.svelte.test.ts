import '../../routes/layout.css';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import ScheduleLanding from './schedule-landing.svelte';

const inApp = { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } };
const post = {
	publicationID: 'post',
	workspaceId: 'workspace',
	weekStartsOn: 0,
	words: 'Launch notes',
	onanother: vi.fn()
};

afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.restoreAllMocks();
	vi.useRealTimers();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.classList.remove('dark');
});

it('bounds the query when Santiago skips Sunday midnight', async () => {
	const read = vi.spyOn(schedulingQueryAPI, 'listPublications').mockResolvedValue([]);
	render(
		ScheduleLanding,
		{ ...post, scheduledAt: '2026-09-06T05:30:00Z', timeZone: 'America/Santiago', platforms: [] },
		inApp
	);
	await expect.poll(() => read.mock.calls.length).toBe(1);
	expect(read.mock.calls[0]?.[1]).toMatchObject({
		calendarFrom: '2026-09-06T04:00:00.000Z',
		calendarBefore: '2026-09-13T03:00:00.000Z'
	});
	expect(page.getByRole('heading', { level: 2 }).element().textContent?.trim()).not.toMatch(/ on$/);
});

it('uses the workspace year and keeps many destinations inside a narrow day', async () => {
	vi.spyOn(schedulingQueryAPI, 'listPublications').mockResolvedValue([]);
	vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
	const { container } = render(
		ScheduleLanding,
		{
			...post,
			scheduledAt: '2026-12-31T12:30:00Z',
			timeZone: 'Pacific/Kiritimati',
			platforms: [
				'x',
				'discord',
				'instagram',
				'facebook',
				'threads',
				'mastodon',
				'linkedin',
				'bluesky',
				'youtube',
				'tiktok',
				'reddit',
				'pinterest',
				'telegram',
				'slack'
			]
		},
		inApp
	);
	container.style.width = '320px';
	container.dir = 'rtl';
	document.documentElement.style.fontSize = '24px';
	document.documentElement.classList.add('dark');
	await expect.element(page.getByRole('heading', { level: 2 })).toHaveTextContent('2027');
	expect(container.scrollWidth).toBeLessThanOrEqual(320);
});
