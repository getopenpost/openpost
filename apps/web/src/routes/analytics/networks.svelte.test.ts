import { expect, it, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Networks from './networks.svelte';
import '../layout.css';

const account = (platform: string, followers: number | undefined, status = 'ok') => ({
	account_id: platform,
	platform,
	username: `${platform}User`,
	status,
	published: 1,
	publication_count: 1,
	followers,
	visibility: { value: 0, measured: 0 },
	engagement: { value: 0, measured: 0 }
});

it('keeps past connections out of the active ranking and lets you select their history', async () => {
	await page.viewport(920, 600);
	const onselect = vi.fn();
	const props = {
		performance: [
			{ ...account('threads', undefined), username: 'rosa' },
			{
				...account('threads', undefined, 'inactive'),
				username: 'rosa',
				account_id: 'old'
			},
			{
				...account('linkedin', undefined, 'inactive'),
				username: 'Aleksandra Wiśniewska-Kowalczyk'
			}
		],
		accounts: [],
		values: new Map([
			['threads', [0, 3, 5, 0, 1, 0, 3]],
			['old', [2, 0, 48, 0, 0, 1, 0]]
		]),
		measure: 'engagement' as const,
		measureLabel: 'Engagement',
		onselect,
		formatValue: String
	};
	const screen = await render(Networks, props);
	const rows = screen.getByRole('listitem');
	expect(rows.elements()).toHaveLength(1);
	await expect.element(rows.first()).toHaveTextContent('12');
	const summary = screen.getByText(/Past connections/);
	await summary.click();
	await expect.element(rows.nth(1)).toHaveTextContent('51');
	await page.viewport(320, 740);
	const root = document.documentElement;
	root.dir = 'rtl';
	root.classList.add('dark');
	root.style.fontSize = '20px';
	const session = cdp();
	if (!('send' in session) || !(session.send instanceof Function)) {
		throw new Error('This test needs a Chromium session');
	}
	try {
		await session.send('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
		});
		await userEvent.keyboard('{Enter}');
		expect(rows.elements()).toHaveLength(1);
		await userEvent.keyboard('{Enter}{Enter}{Enter}{Enter}{Enter}');
		await expect.element(rows.nth(1)).toHaveTextContent('51');
		expect(root.scrollWidth).toBeLessThanOrEqual(320);
		const history = screen.getByRole('button', {
			name: /Show only .*rosa.*Inactive/i
		});
		await history.click();
		expect(onselect).toHaveBeenCalledWith('old');
		await screen.rerender({ ...props, filtered: true });
		expect(summary.elements()).toHaveLength(0);
		await expect.element(history).toBeVisible();
	} finally {
		await session.send('Emulation.setEmulatedMedia', { features: [] });
		root.removeAttribute('dir');
		root.classList.remove('dark');
		root.style.removeProperty('font-size');
	}
});

it('ranks only comparable accounts and explains the rest on a phone', async () => {
	await page.viewport(320, 900);
	const screen = await render(Networks, {
		performance: [
			account('slack', undefined),
			account('youtube', 1050),
			account('mastodon', undefined, 'permission_required'),
			account('bluesky', 24),
			account('threads', 310)
		],
		accounts: [
			{
				id: 'slack',
				username: 'slackUser',
				platform: 'slack',
				status: 'ok',
				account_supported: true,
				content_supported: true,
				follower_series: [],
				metric_metadata: {},
				metrics: { members: 138 },
				missing_account_scopes: [],
				missing_content_scopes: [],
				stale: false
			}
		],
		values: new Map([
			['bluesky', [2, 2]],
			['threads', [12, -2]]
		]),
		measure: 'followers',
		measureLabel: 'Followers',
		onselect: () => {},
		formatValue: String
	});
	const rows = screen.getByTestId('analytics-account-performance').elements();
	expect(rows).toHaveLength(5);
	const slack = rows.find((row) => row.textContent?.includes('slackUser'));
	expect(slack?.textContent).toContain('138 members');
	expect(slack?.textContent).not.toContain('138 now');
	// The change leads. The audience stays beside it as a plain number.
	expect(rows[0].textContent).toMatch(/\+10\s*310 now/);
	expect(rows[1].textContent).toMatch(/\+4\s*24 now/);
	// A YouTube count stays visible but never ranks against the other networks.
	const youtube = rows.findIndex((row) => row.textContent?.includes('1050'));
	expect(youtube).toBeGreaterThan(1);
	const reconnect = rows.find((row) => row.textContent?.includes('mastodonUser'));
	expect(reconnect?.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=accounts');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});

it('scales a long history without spreading every account day into one call', async () => {
	const values = new Map(
		Array.from({ length: 400 }, (_, id) => [String(id), Array(365).fill(1)] as const)
	);
	const screen = await render(Networks, {
		performance: [{ ...account('threads', 0), account_id: '0' }],
		accounts: [],
		values,
		measure: 'followers',
		measureLabel: 'Followers',
		onselect: vi.fn(),
		formatValue: String
	});
	await expect
		.element(screen.getByTestId('analytics-account-performance'))
		.toHaveTextContent('365');
});
