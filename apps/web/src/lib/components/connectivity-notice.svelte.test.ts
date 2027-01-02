import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { serverConnection } from '#lib/server-connection.svelte.ts';
import ConnectivityNotice from './connectivity-notice.svelte';

afterEach(() => vi.restoreAllMocks());

it('says the connection is gone, then clears itself once it returns', async () => {
	const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
	const health = vi.spyOn(window, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
	const stop = serverConnection.watch();
	await render(ConnectivityNotice);

	online.mockReturnValue(false);
	window.dispatchEvent(new Event('offline'));
	await expect.element(page.getByText('You are offline. Reconnecting…')).toBeVisible();

	// The network is back but OpenPost still does not answer.
	online.mockReturnValue(true);
	window.dispatchEvent(new Event('online'));
	await expect.element(page.getByText("Can't reach OpenPost. Reconnecting…")).toBeVisible();

	// OpenPost answers again and says that its database does not.
	const waiting = JSON.stringify({ status: 503, code: 'database_unavailable' });
	health.mockImplementation(async (input) =>
		String(input).endsWith('/health')
			? new Response('{}')
			: new Response(waiting, { status: 503, headers: { 'content-type': 'application/json' } })
	);
	await serverConnection.check();
	await expect
		.element(page.getByText("OpenPost can't reach its database. Reconnecting…"))
		.toBeVisible();

	health.mockImplementation(async () => new Response('{}'));
	await serverConnection.check();
	await expect.element(page.getByText('Back online')).toBeVisible();
	await expect.element(page.getByText('Back online'), { timeout: 4_000 }).not.toBeInTheDocument();
	stop();
});
