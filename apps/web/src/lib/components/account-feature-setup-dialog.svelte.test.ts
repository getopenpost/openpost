import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import type { AccountFeatureState } from '#lib/account-feature-setup.ts';
import AccountFeatureSetupDialog from './account-feature-setup-dialog.svelte';
import '../../routes/layout.css';

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.restoreAllMocks();
	queryClient.clear();
});

const facebookAccount: SocialAccount = {
	id: 'acc-fb',
	slug: 'facebook-page',
	platform: 'facebook',
	account_id: 'fb-1',
	account_username: 'Asfaruk',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: true,
	messages_enabled: false,
	thread_replies_supported: true
};

function mockAccountFeaturesGet(features: AccountFeatureState[]) {
	return vi.spyOn(client, 'GET').mockResolvedValue({
		data: features,
		response: new Response()
	});
}

function mockAccountFeaturesPost() {
	return vi.spyOn(client, 'POST').mockResolvedValue({
		data: [],
		response: new Response()
	});
}

describe('AccountFeatureSetupDialog', () => {
	it('asks the user which optional features to sync after connecting and saves choices', async () => {
		const getSpy = mockAccountFeaturesGet([
			{
				workspace_id: 'ws-1',
				social_account_id: 'acc-fb',
				platform: 'facebook',
				feature: 'messaging',
				supported: true,
				availability: 'available',
				reason_code: 'available',
				stored_exists: false,
				stored_enabled: false,
				effective_enabled: false
			},
			{
				workspace_id: 'ws-1',
				social_account_id: 'acc-fb',
				platform: 'facebook',
				feature: 'engagement',
				supported: true,
				availability: 'available',
				reason_code: 'available',
				stored_exists: true,
				stored_enabled: true,
				source: 'connect_default',
				effective_enabled: true
			},
			{
				workspace_id: 'ws-1',
				social_account_id: 'acc-fb',
				platform: 'facebook',
				feature: 'analytics',
				supported: true,
				availability: 'available',
				reason_code: 'available',
				stored_exists: true,
				stored_enabled: true,
				source: 'connect_default',
				effective_enabled: true
			}
		]);
		const postSpy = mockAccountFeaturesPost();
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb'],
			accounts: [facebookAccount],
			onDone
		});

		await expect.element(page.getByRole('heading', { name: 'Choose what to sync' })).toBeVisible();
		const dmSwitch = page.getByRole('switch', { name: /Direct messages/ });
		const inboxSwitch = page.getByRole('switch', { name: /Inbox activity/ });
		const analyticsSwitch = page.getByRole('switch', { name: /Analytics/ });
		await expect.element(dmSwitch).toHaveAttribute('aria-checked', 'false');
		await expect.element(inboxSwitch).toHaveAttribute('aria-checked', 'true');
		await expect.element(analyticsSwitch).toHaveAttribute('aria-checked', 'true');

		await dmSwitch.click();
		await expect.element(dmSwitch).toHaveAttribute('aria-checked', 'true');

		await page.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => onDone.mock.calls.length).toBe(1);
		expect(getSpy).toHaveBeenCalledWith(
			'/account-features',
			expect.objectContaining({
				params: { query: { workspace_id: 'ws-1', account_ids: 'acc-fb' } }
			})
		);
		expect(postSpy).toHaveBeenCalledWith('/account-features', {
			body: {
				workspace_id: 'ws-1',
				choices: [
					{ account_id: 'acc-fb', feature: 'messaging', enabled: true, source: 'user_save' },
					{ account_id: 'acc-fb', feature: 'engagement', enabled: true, source: 'user_save' },
					{ account_id: 'acc-fb', feature: 'analytics', enabled: true, source: 'user_save' }
				]
			}
		});
	});

	it('skips the dialog without saving when Skip is clicked', async () => {
		mockAccountFeaturesGet([
			{
				workspace_id: 'ws-1',
				social_account_id: 'acc-fb',
				platform: 'facebook',
				feature: 'messaging',
				supported: true,
				availability: 'available',
				reason_code: 'available',
				stored_exists: false,
				stored_enabled: false,
				effective_enabled: false
			}
		]);
		const postSpy = vi.spyOn(client, 'POST');
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb'],
			accounts: [facebookAccount],
			onDone
		});

		await expect.element(page.getByRole('heading', { name: 'Choose what to sync' })).toBeVisible();
		await page.getByRole('button', { name: 'Skip' }).click();
		await expect.poll(() => onDone.mock.calls.length).toBe(1);
		expect(postSpy).not.toHaveBeenCalled();
	});

	it('skips automatically when all available features were already explicitly saved by the user', async () => {
		mockAccountFeaturesGet([
			{
				workspace_id: 'ws-1',
				social_account_id: 'acc-fb',
				platform: 'facebook',
				feature: 'messaging',
				supported: true,
				availability: 'available',
				reason_code: 'available',
				stored_exists: true,
				stored_enabled: true,
				source: 'user_save',
				effective_enabled: true
			}
		]);
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb'],
			accounts: [facebookAccount],
			onDone
		});

		await expect.poll(() => onDone.mock.calls.length).toBe(1);
		expect(document.querySelector('[data-testid="account-feature-setup-dialog"]')).toBeNull();
	});
});
