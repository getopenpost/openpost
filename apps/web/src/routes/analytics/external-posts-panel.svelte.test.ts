import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import {
	externalAnalyticsAPI,
	externalPollInterval,
	type ExternalAnalyticsState
} from '#lib/query/external-analytics.ts';
import { queryClient } from '#lib/query/client.ts';
import ExternalPostsPanel from './external-posts-panel.svelte';
import '../layout.css';

const off: ExternalAnalyticsState = {
	account_id: 'page',
	supported: true,
	enabled: false,
	automatic: false,
	history_days: 0,
	status: 'off',
	tracked: 0,
	measured: 0,
	links: []
};
const found: ExternalAnalyticsState = {
	...off,
	enabled: true,
	automatic: true,
	history_days: 90,
	status: 'pending',
	tracked: 12,
	measured: 5
};

afterEach(() => {
	vi.restoreAllMocks();
	queryClient.clear();
	document.documentElement.dir = 'ltr';
});

function show(
	state: ExternalAnalyticsState,
	props: { canEdit?: boolean; accounts?: { id: string; label: string }[] } = {}
) {
	vi.spyOn(externalAnalyticsAPI, 'read').mockImplementation(async (_, id) => ({
		...state,
		account_id: id
	}));
	return render(
		ExternalPostsPanel,
		{
			open: true,
			workspaceId: 'workspace',
			accounts: [
				{ id: 'page', label: 'Harbour Notes · LinkedIn' },
				{ id: 'threads', label: 'harbour.notes · Threads' }
			],
			canEdit: true,
			timezone: 'UTC',
			...props
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('starts tracking with the chosen history and shows how much is measured', async () => {
	await page.viewport(1024, 800);
	const configure = vi.spyOn(externalAnalyticsAPI, 'configure').mockResolvedValue(found);
	show(off);
	await page.getByRole('button', { name: 'What to include' }).click();
	await page.getByRole('option', { name: 'Last 90 days and new posts' }).click();
	expect(configure).toHaveBeenCalledWith('workspace', 'page', {
		enabled: true,
		automatic: true,
		history_days: 90
	});
	await expect.element(page.getByText('Looking for posts…')).toBeVisible();
	await expect.element(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
	await expect.element(page.getByText('Without metrics')).toBeVisible();
	await expect.element(page.getByText('7', { exact: true })).toBeVisible();
});

it('offers only future posts on channels that send updates', async () => {
	await page.viewport(320, 740);
	const configure = vi.spyOn(externalAnalyticsAPI, 'configure').mockResolvedValue({
		...off,
		enabled: true,
		updates_only: true,
		automatic: true,
		status: 'listening'
	});
	show({ ...off, updates_only: true });
	await page.getByRole('button', { name: 'What to include' }).click();
	expect(page.getByRole('option').elements()).toHaveLength(2);
	await page.getByRole('option', { name: 'New posts from now on' }).click();
	expect(configure).toHaveBeenCalledWith('workspace', 'page', {
		enabled: true,
		automatic: true,
		history_days: 0
	});
	await expect.element(page.getByText(/Telegram sends reactions/)).toBeVisible();
	expect(page.getByRole('textbox', { name: 'Add a post link' }).elements()).toHaveLength(0);
});

it('checks a link before sending it and keeps it when the server refuses', async () => {
	await page.viewport(1024, 800);
	const track = vi
		.spyOn(externalAnalyticsAPI, 'track')
		.mockRejectedValueOnce(new Error('refused'))
		.mockResolvedValueOnce({
			...found,
			automatic: false,
			history_days: 0,
			links: [{ url: 'https://www.linkedin.com/feed/update/1', status: 'not_found' }]
		});
	show(off);
	const field = page.getByRole('textbox', { name: 'Add a post link' });
	const add = page.getByRole('button', { name: 'Add', exact: true });
	await field.fill('linkedin.com');
	await add.click();
	await expect.element(page.getByText('Enter the full https link to a post.')).toBeVisible();
	expect(track).not.toHaveBeenCalled();

	await field.fill('https://www.linkedin.com/feed/update/1');
	await add.click();
	await expect.element(page.getByText('Could not add this link. Try again.')).toBeVisible();
	await expect.element(field).toHaveValue('https://www.linkedin.com/feed/update/1');
	await add.click();
	await expect.element(page.getByText('Not found on this account')).toBeVisible();
	await expect.element(field).toHaveValue('');
	expect(track).toHaveBeenLastCalledWith(
		'workspace',
		'page',
		'https://www.linkedin.com/feed/update/1'
	);
});

it('shows a link it will not open as text', async () => {
	show({
		...found,
		links: [
			{ url: '', status: 'not_found' },
			{ url: '', status: 'pending' },
			{ url: 'ftp://files.example/post', status: 'not_found' }
		]
	});
	const list = page.getByTestId('external-post-links');
	await expect.element(list.getByText('ftp://files.example/post')).toBeVisible();
	expect(list.getByRole('listitem').elements()).toHaveLength(3);
	expect(list.element().querySelector('a')).toBeNull();
});

it('says why an account cannot be tracked, and still lets it be turned off', async () => {
	await page.viewport(1024, 800);
	const configure = vi.spyOn(externalAnalyticsAPI, 'configure').mockResolvedValue(off);
	show({ ...found, supported: false, reason: 'reconnect' });
	await expect
		.element(page.getByText('Reconnect this account so OpenPost can find its posts.'))
		.toBeVisible();
	expect(page.getByRole('textbox', { name: 'Add a post link' }).elements()).toHaveLength(0);
	await page.getByRole('button', { name: 'What to include' }).click();
	await page.getByRole('option', { name: 'Off' }).click();
	expect(configure).toHaveBeenCalledWith('workspace', 'page', {
		enabled: false,
		automatic: false,
		history_days: 0
	});
});

it('leaves people who cannot edit with the state only', async () => {
	await page.viewport(1024, 800);
	show(found, { canEdit: false });
	await expect.element(page.getByRole('button', { name: 'What to include' })).toBeDisabled();
	expect(page.getByRole('textbox', { name: 'Add a post link' }).elements()).toHaveLength(0);
});

it('fits a 320px right-to-left phone with long links and a full history', async () => {
	await page.viewport(320, 700);
	document.documentElement.dir = 'rtl';
	show({
		...found,
		status: 'cost_limited',
		tracked: 128_450,
		measured: 97_312,
		last_scan_at: '2026-12-26T21:40:00Z',
		next_scan_at: '2026-12-27T00:00:00Z',
		links: ['pending', 'tracked', 'already_tracked', 'not_found'].map((status) => ({
			url: `https://www.linkedin.com/feed/update/urn-li-activity-${'7'.repeat(80)}-${status}`,
			status
		}))
	});
	const dialog = page.getByRole('dialog');
	await expect.element(page.getByText('Already in Analytics')).toBeInTheDocument();
	const box = dialog.element().getBoundingClientRect();
	expect(box.left).toBeGreaterThanOrEqual(0);
	expect(box.right).toBeLessThanOrEqual(320);
	const wide = [...dialog.element().querySelectorAll('*')].filter((element) => {
		const { left, right, width } = element.getBoundingClientRect();
		const clipped = element.closest('.truncate, .sr-only, [role="progressbar"]');
		return width > 0 && !clipped && (left < -0.5 || right > 320.5);
	});
	expect(wide).toEqual([]);
	const button = page.getByRole('button', { name: 'Add', exact: true }).element();
	// The English fallback must still read left to right in an Arabic layout.
	const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
	const positions: number[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
			continue;
		for (let i = 0; i < (node.textContent?.length ?? 0); i++) {
			const range = new Range();
			range.setStart(node, i);
			range.setEnd(node, i + 1);
			const rect = range.getBoundingClientRect();
			if (rect.width > 0) positions.push(rect.left);
		}
	}

	expect(positions.length).toBeGreaterThanOrEqual(3);
	expect(positions[positions.length - 3]).toBeLessThan(positions[positions.length - 1]);
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => page.getByRole('dialog').elements()).toHaveLength(0);
});

it('polls only while a check can still bring something', () => {
	expect(externalPollInterval(off)).toBe(false);
	expect(externalPollInterval(found)).toBe(5_000);
	expect(externalPollInterval({ ...found, status: 'complete' })).toBe(30_000);
	const settled = { ...found, status: 'complete', tracked: 5 };
	expect(externalPollInterval(settled)).toBe(false);
	expect(
		externalPollInterval({
			...settled,
			links: [{ url: 'https://a.test/1', status: 'pending' }]
		})
	).toBe(5_000);
	expect(externalPollInterval({ ...found, supported: false })).toBe(false);
});

it('distinguishes LinkedIn app approval from an expired connection', async () => {
	await page.viewport(390, 760);
	show({ ...off, supported: false, reason: 'linkedin_member_access' });
	await expect.element(page.getByText(/LinkedIn requires separate approval/)).toBeVisible();
	expect(page.getByRole('textbox').elements()).toHaveLength(0);
});

it('requires a separate decision before enabling paid X reads', async () => {
	await page.viewport(390, 760);
	document.documentElement.classList.add('dark');
	try {
		const configure = vi
			.spyOn(externalAnalyticsAPI, 'configure')
			.mockResolvedValue({ ...found, metered: true });
		show({ ...off, metered: true }, { accounts: [{ id: 'x', label: 'Harbour Notes · X' }] });
		expect(page.getByRole('textbox').elements()).toHaveLength(0);
		const choose = async () => {
			await page.getByRole('button', { name: 'What to include' }).click();
			await page.getByRole('option', { name: 'Last 90 days and new posts' }).click();
		};
		await choose();
		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(configure).not.toHaveBeenCalled();
		await choose();
		await page.getByRole('button', { name: 'Enable paid reads' }).click();
		expect(configure).toHaveBeenCalledWith('workspace', 'x', {
			enabled: true,
			automatic: true,
			history_days: 90,
			allow_paid_reads: true
		});
	} finally {
		document.documentElement.classList.remove('dark');
	}
});
