import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { authQueryAPI } from '#lib/query/auth.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import SecuritySettingsTab from './SecuritySettingsTab.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	auth.setUser(null);
});

it('keeps password confirmation and removal on the selected passkey', async () => {
	await page.viewport(320, 800);
	const created_at = '2026-03-15T12:00:00Z';
	const user = {
		...userProfileDefaults,
		id: 'owner',
		username: 'owner',
		email: 'owner@example.com',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at
	};
	await auth.setUser(user);
	const phone = { id: 'phone', name: 'Phone', created_at, last_used_at: created_at };
	const laptop = { ...phone, id: 'laptop', name: 'Laptop' };
	const status = {
		user,
		totp_enabled: false,
		methods: ['passkey'],
		passkeys: [phone, laptop],
		api_tokens: 0,
		connected_apps: 0
	};
	vi.spyOn(authQueryAPI, 'getSecurityStatus').mockResolvedValue(status);
	vi.spyOn(authQueryAPI, 'listOIDCIdentities').mockResolvedValue([]);
	vi.spyOn(authQueryAPI, 'listLinkableOIDCProviders').mockResolvedValue([]);
	vi.spyOn(authQueryAPI, 'getEmailChangeStatus').mockResolvedValue({ available: false });
	vi.spyOn(authQueryAPI, 'listAuthSessions').mockResolvedValue([]);
	const remove = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { ...status, passkeys: [phone] },
		response: new Response()
	});
	const { container } = render(SecuritySettingsTab);
	// A server without mail cannot confirm a new address, so it does not offer to change it.
	await expect.element(page.getByText('This server does not send email')).toBeVisible();
	await expect
		.element(page.getByTestId('email-change-card').getByRole('button'))
		.not.toBeInTheDocument();
	container.style.padding = '16px';
	const row = page.getByRole('listitem').filter({ hasText: 'Laptop' });
	const action = row.getByRole('button', { name: 'Remove' });
	await action.click();
	const password = row.getByLabelText('Current password');
	await expect.element(password).toHaveFocus();
	await expect.element(action).toBeDisabled();
	await password.fill('discarded');
	await row.getByRole('button', { name: 'Cancel' }).click();
	await expect.element(action).toHaveFocus();
	await action.click();
	await expect.element(password).toHaveValue('');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	expect(remove).not.toHaveBeenCalled();
	await password.fill('example-password');
	await action.click();
	await expect.element(page.getByText('Laptop')).not.toBeInTheDocument();
	await expect.element(page.getByText('Phone')).toBeVisible();
	expect(remove).toHaveBeenCalledWith('/auth/security/passkeys/{passkey_id}/remove', {
		params: { path: { passkey_id: 'laptop' } },
		body: { current_password: 'example-password' }
	});
});
