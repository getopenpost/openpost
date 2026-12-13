import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import AccountPublishingCheck from './account-publishing-check.svelte';
import { accountPublishingReadiness } from './account-publishing-readiness.ts';

const reconnectDecision = {
	state: 'reconnect_required',
	publishable: false,
	blockers: [{ code: 'authorization_expired' }]
};

it('stays silent without a known problem and offers no manual check', async () => {
	const { container } = render(AccountPublishingCheck, {
		platform: 'Bluesky',
		retry: vi.fn()
	});
	expect(container.textContent?.trim()).toBe('');
	expect(page.getByRole('button').elements()).toHaveLength(0);
});

it('shows a known problem with reconnect', async () => {
	const reconnect = vi.fn();
	const readiness = accountPublishingReadiness({
		providers: [
			{
				profiles: [
					{
						social_account_id: 'a',
						immediate: reconnectDecision,
						scheduled: reconnectDecision
					}
				]
			}
		]
	}).get('a');
	render(AccountPublishingCheck, {
		readiness,
		platform: 'Bluesky',
		retry: vi.fn(),
		reconnect
	});
	await expect.element(page.getByRole('status')).toHaveTextContent(/Bluesky/);
	await page.getByRole('button', { name: 'Reconnect account' }).click();
	expect(reconnect).toHaveBeenCalledOnce();
});

it('only names the blocked operation when the other one is unsupported', async () => {
	const readiness = accountPublishingReadiness({
		providers: [
			{
				profiles: [
					{
						social_account_id: 'a',
						immediate: reconnectDecision,
						scheduled: { state: 'unsupported', publishable: false }
					}
				]
			}
		]
	}).get('a');
	render(AccountPublishingCheck, { readiness, platform: 'Bluesky', retry: vi.fn() });
	const status = page.getByRole('status');
	await expect.element(status).toHaveTextContent('Publish now');
	expect(status.element().textContent).not.toContain('Schedule');
});
