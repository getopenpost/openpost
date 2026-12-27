import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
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
