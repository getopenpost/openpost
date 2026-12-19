import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Performance from './analytics-account-performance.svelte';
import '../../routes/layout.css';

it('keeps individual YouTube counts visible without declaring a winner against them', async () => {
	await page.viewport(1280, 900);
	const items = ['youtube', 'bluesky'].map((platform, index) => ({
		account_id: platform,
		platform,
		username: platform + 'User',
		status: 'ok',
		published: 1,
		publication_count: 1,
		followers: index ? 24 : 1050,
		visibility: { value: 0, measured: 0 },
		engagement: { value: 0, measured: 0 }
	}));
	const screen = await render(Performance, {
		items,
		onselect: () => {},
		formatValue: String,
		defaultSort: 'followers'
	});
	const table = screen.getByRole('table').element();
	const rows = table.querySelectorAll('tbody tr');
	expect(rows[0]?.textContent).toContain('24');
	expect(rows[1]?.textContent).toContain('1050');
	expect(table.textContent).not.toContain('Top');
});
