import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { Toaster } from '@openpost/ui/components/sonner';
import ConnectivityNotice from './connectivity-notice.svelte';

afterEach(() => vi.restoreAllMocks());

it('replaces the offline message once the connection returns', async () => {
	const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
	await render(Toaster);
	await render(ConnectivityNotice);

	online.mockReturnValue(false);
	window.dispatchEvent(new Event('offline'));
	await expect.element(page.getByText('You are offline')).toBeVisible();

	online.mockReturnValue(true);
	window.dispatchEvent(new Event('online'));
	await expect.element(page.getByText('You are back online. You can continue.')).toBeVisible();
	await expect.element(page.getByText('You are offline')).not.toBeInTheDocument();
});
