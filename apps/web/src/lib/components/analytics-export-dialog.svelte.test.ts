import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import AnalyticsExportDialog from './analytics-export-dialog.svelte';

const props = {
	open: true,
	workspaceId: 'workspace',
	days: 30,
	accounts: [
		{ id: 'one', platform: 'x', username: 'acorn' },
		{ id: 'two', platform: 'youtube', username: 'oak' }
	],
	metrics: []
};

it('does not widen the export when the last filtered account is unchecked', async () => {
	const requestExport = vi.fn().mockResolvedValue({ error: true, response: new Response() });
	const screen = await render(AnalyticsExportDialog, {
		...props,
		accountIds: ['one'],
		requestExport
	});
	const download = screen.getByRole('button', { name: 'Download' });
	await screen.getByRole('checkbox', { name: /acorn/ }).click();
	await expect.element(download).toBeDisabled();

	await screen.getByRole('checkbox', { name: /oak/ }).click();
	await download.click();
	expect(requestExport).toHaveBeenCalledWith(expect.objectContaining({ account_ids: 'two' }));
});

it('offers row grouping only when the export includes a grouped report', async () => {
	const screen = await render(AnalyticsExportDialog, props);
	const grouping = screen.getByLabelText('Group rows by');
	await expect.element(grouping).toBeVisible();
	await screen.getByLabelText('Table').click();
	await screen.getByRole('option', { name: 'Daily trends' }).click();
	await expect.element(grouping).not.toBeInTheDocument();
	await screen.getByRole('button', { name: /Excel/ }).click();
	await expect.element(grouping).toBeVisible();
});
