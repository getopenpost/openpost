import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import InstanceBackupSettings from './InstanceBackupSettings.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	queryClient.clear();
});

const pending = {
	created_at: '2026-07-14T13:00:00Z',
	app_version: '8.0.0',
	database_bytes: 4096,
	media_files: 17,
	media_bytes: 5242880,
	schema_version: 1
};

function showBackup() {
	return render(
		InstanceBackupSettings,
		{ active: true, userID: 'operator' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('blocks competing restore actions until discard finishes on a narrow phone', async () => {
	await page.viewport(320, 800);
	const discard = Promise.withResolvers<Response>();
	const status = { supported: true, restore_points: [] };
	vi.stubGlobal(
		'fetch',
		vi
			.fn()
			.mockResolvedValueOnce(Response.json({ ...status, pending }))
			.mockReturnValueOnce(discard.promise)
			.mockResolvedValueOnce(Response.json(status))
	);
	const { container } = showBackup();
	container.style.padding = '24px';
	const restore = page.getByRole('button', { name: 'Restore this backup' });
	const discardButton = page.getByRole('button', { name: 'Discard' });
	await discardButton.click();
	expect(discardButton.element()).toBeDisabled();
	expect(discardButton.element()).toHaveAttribute('aria-busy', 'true');
	expect(restore.element()).toBeDisabled();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	discard.resolve(new Response());
	const upload = page.getByRole('button', { name: m.settings_backup_choose_file() });
	await expect.element(upload).toBeEnabled();
	expect(upload.all()).toHaveLength(1);
});
