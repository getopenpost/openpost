import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ExportMenu from './export-menu.svelte';

it('exports the range and accounts the page shows, and stays open when it fails', async () => {
	const requestExport = vi.fn().mockResolvedValue({ error: true, response: new Response() });
	const screen = await render(ExportMenu, {
		workspaceId: 'workspace',
		days: 30,
		from: '2026-07-21',
		to: '2026-07-22',
		rangeLabel: 'Jul 21 to 22',
		accountIds: ['two'],
		accountLabel: '@oak',
		timezone: 'Europe/Lisbon',
		includesYouTube: false,
		requestExport
	});
	await screen.getByTestId('analytics-export').click();
	await screen.getByRole('button', { name: 'Download' }).click();
	expect(requestExport).toHaveBeenCalledWith(
		expect.objectContaining({
			from: '2026-07-21',
			to: '2026-07-22',
			account_ids: 'two',
			timezone: 'Europe/Lisbon'
		})
	);
	await expect.element(screen.getByText('Jul 21 to 22 · @oak')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Download' })).toBeEnabled();
});
