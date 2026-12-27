import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import type { AccountFeatureState, ExternalCommentSetting } from '#lib/account-feature-setup.ts';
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

const youtubeAccount: SocialAccount = {
	id: 'acc-yt',
	slug: 'youtube-channel',
	platform: 'youtube',
	account_id: 'yt-1',
	account_username: 'StudioChannel',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: false,
	messages_enabled: false,
	thread_replies_supported: false
};

const linkedinAccount: SocialAccount = {
	id: 'acc-li',
	slug: 'linkedin-profile',
	platform: 'linkedin',
	account_id: 'urn:li:person:1',
	account_username: 'Founder',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: false,
	messages_enabled: false,
	thread_replies_supported: false
};

function mockAccountSetupGets(
	features: AccountFeatureState[],
	externalSettings: ExternalCommentSetting[] = []
) {
	return vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		if (path === '/external-comment-settings') {
			return {
				data: { settings: externalSettings },
				response: new Response()
			};
		}
		return {
			data: features,
			response: new Response()
		};
	});
}

function mockAccountFeaturesPost() {
	return vi.spyOn(client, 'POST').mockResolvedValue({
		data: [],
		response: new Response()
	});
}

function mockExternalCommentsPut() {
	return vi.spyOn(client, 'PUT').mockResolvedValue({
		data: {
			setting: {
				social_account_id: 'acc-fb',
				supported: true,
				default_enabled_for_new: true,
				stored_exists: true,
				enabled: true,
				effective_enabled: true
			}
		},
		response: new Response()
	});
}

describe('AccountFeatureSetupDialog', () => {
	it('asks the user which optional features to sync after connecting and saves choices', async () => {
		const getSpy = mockAccountSetupGets([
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
		const putSpy = mockExternalCommentsPut();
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
		expect(getSpy).toHaveBeenCalledWith(
			'/external-comment-settings',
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
		expect(putSpy).not.toHaveBeenCalled();
	});

	it('pre-selects external comments from default_enabled_for_new and saves both endpoints', async () => {
		mockAccountSetupGets(
			[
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
					social_account_id: 'acc-yt',
					platform: 'youtube',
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
					social_account_id: 'acc-li',
					platform: 'linkedin',
					feature: 'engagement',
					supported: true,
					availability: 'available',
					reason_code: 'available',
					stored_exists: true,
					stored_enabled: true,
					source: 'connect_default',
					effective_enabled: true
				}
			],
			[
				{
					social_account_id: 'acc-fb',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				},
				{
					social_account_id: 'acc-yt',
					supported: true,
					default_enabled_for_new: false,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				},
				{
					social_account_id: 'acc-li',
					supported: false,
					default_enabled_for_new: false,
					stored_exists: false,
					reason: 'linkedin_personal_external_unsupported',
					enabled: false,
					effective_enabled: false
				}
			]
		);
		const postSpy = mockAccountFeaturesPost();
		const putSpy = mockExternalCommentsPut();
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb', 'acc-yt', 'acc-li'],
			accounts: [facebookAccount, youtubeAccount, linkedinAccount],
			onDone
		});

		await expect.element(page.getByRole('heading', { name: 'Choose what to sync' })).toBeVisible();
		const fbExternalRow = page.getByTestId('feature-acc-fb-external-comments');
		const ytExternalRow = page.getByTestId('feature-acc-yt-external-comments');
		const liExternalRow = page.getByTestId('feature-acc-li-external-comments');

		await expect.element(fbExternalRow).toBeVisible();
		await expect.element(ytExternalRow).toBeVisible();
		await expect.element(liExternalRow).not.toBeInTheDocument();

		const fbExternalSwitch = fbExternalRow.getByRole('switch', {
			name: /Include comments on posts outside OpenPost/
		});
		const ytExternalSwitch = ytExternalRow.getByRole('switch', {
			name: /Include comments on posts outside OpenPost/
		});
		await expect.element(fbExternalSwitch).toHaveAttribute('aria-checked', 'true');
		await expect.element(ytExternalSwitch).toHaveAttribute('aria-checked', 'false');

		await ytExternalSwitch.click();
		await expect.element(ytExternalSwitch).toHaveAttribute('aria-checked', 'true');

		await page.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => onDone.mock.calls.length).toBe(1);

		expect(postSpy).toHaveBeenCalledWith('/account-features', {
			body: {
				workspace_id: 'ws-1',
				choices: [
					{ account_id: 'acc-fb', feature: 'engagement', enabled: true, source: 'user_save' },
					{ account_id: 'acc-yt', feature: 'engagement', enabled: true, source: 'user_save' },
					{ account_id: 'acc-li', feature: 'engagement', enabled: true, source: 'user_save' }
				]
			}
		});
		expect(putSpy).toHaveBeenCalledTimes(2);
		expect(putSpy).toHaveBeenCalledWith('/accounts/{account_id}/external-comments', {
			params: { path: { account_id: 'acc-fb' } },
			body: { enabled: true }
		});
		expect(putSpy).toHaveBeenCalledWith('/accounts/{account_id}/external-comments', {
			params: { path: { account_id: 'acc-yt' } },
			body: { enabled: true }
		});
	});

	it('hides the external comments sub-toggle and skips saving it when engagement is toggled off', async () => {
		mockAccountSetupGets(
			[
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
				}
			],
			[
				{
					social_account_id: 'acc-fb',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				}
			]
		);
		const postSpy = mockAccountFeaturesPost();
		const putSpy = mockExternalCommentsPut();
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb'],
			accounts: [facebookAccount],
			onDone
		});

		await expect.element(page.getByTestId('feature-acc-fb-external-comments')).toBeVisible();
		const inboxSwitch = page.getByRole('switch', { name: /Inbox activity/ });
		await inboxSwitch.click();
		await expect.element(inboxSwitch).toHaveAttribute('aria-checked', 'false');
		await expect
			.element(page.getByTestId('feature-acc-fb-external-comments'))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => onDone.mock.calls.length).toBe(1);
		expect(postSpy).toHaveBeenCalledWith('/account-features', {
			body: {
				workspace_id: 'ws-1',
				choices: [
					{ account_id: 'acc-fb', feature: 'engagement', enabled: false, source: 'user_save' }
				]
			}
		});
		expect(putSpy).not.toHaveBeenCalled();
	});

	it('preserves explicit disabled external comments and already-decided engagement on reconnected accounts', async () => {
		mockAccountSetupGets(
			[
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
					social_account_id: 'acc-yt',
					platform: 'youtube',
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
					social_account_id: 'acc-yt',
					platform: 'youtube',
					feature: 'engagement',
					supported: true,
					availability: 'available',
					reason_code: 'available',
					stored_exists: true,
					stored_enabled: true,
					source: 'user_save',
					effective_enabled: true
				}
			],
			[
				{
					social_account_id: 'acc-fb',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: true,
					enabled: false,
					effective_enabled: false
				},
				{
					social_account_id: 'acc-yt',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				}
			]
		);
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb', 'acc-yt'],
			accounts: [facebookAccount, youtubeAccount],
			onDone
		});

		await expect.element(page.getByRole('heading', { name: 'Choose what to sync' })).toBeVisible();
		const fbExternalSwitch = page
			.getByTestId('feature-acc-fb-external-comments')
			.getByRole('switch', { name: /Include comments on posts outside OpenPost/ });
		const ytExternalSwitch = page
			.getByTestId('feature-acc-yt-external-comments')
			.getByRole('switch', { name: /Include comments on posts outside OpenPost/ });

		await expect.element(fbExternalSwitch).toHaveAttribute('aria-checked', 'false');
		await expect.element(ytExternalSwitch).toHaveAttribute('aria-checked', 'false');
	});

	it('keeps the dialog open with an error notice when saving external comments fails', async () => {
		mockAccountSetupGets(
			[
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
				}
			],
			[
				{
					social_account_id: 'acc-fb',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				}
			]
		);
		mockAccountFeaturesPost();
		vi.spyOn(client, 'PUT').mockResolvedValue({
			error: { status: 500, detail: 'failed to save external comment setting' },
			response: new Response(null, { status: 500 })
		});
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb'],
			accounts: [facebookAccount],
			onDone
		});

		await expect.element(page.getByTestId('feature-acc-fb-external-comments')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Skip' })).toBeVisible();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect
			.element(
				page.getByText(
					/Your feature choices were saved, but external post comments could not be updated\./
				)
			)
			.toBeVisible();
		const footer = page.elementLocator(document.querySelector('form')!);
		await expect.element(footer.getByRole('button', { name: 'Close' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
		expect(onDone).not.toHaveBeenCalled();
	});

	it('names failed accounts on multi-account failure and skips already-saved requests on retry', async () => {
		mockAccountSetupGets(
			[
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
					social_account_id: 'acc-yt',
					platform: 'youtube',
					feature: 'engagement',
					supported: true,
					availability: 'available',
					reason_code: 'available',
					stored_exists: true,
					stored_enabled: true,
					source: 'connect_default',
					effective_enabled: true
				}
			],
			[
				{
					social_account_id: 'acc-fb',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				},
				{
					social_account_id: 'acc-yt',
					supported: true,
					default_enabled_for_new: true,
					stored_exists: false,
					enabled: false,
					effective_enabled: false
				}
			]
		);
		const postSpy = mockAccountFeaturesPost();
		let failYoutube = true;
		const putSpy = vi.spyOn(client, 'PUT').mockImplementation(async (_path, init) => {
			// SAFETY: PUT mock receives openapi-fetch init options whose path params carry account_id.
			const accountId = (init as { params?: { path?: { account_id?: string } } })?.params?.path
				?.account_id;
			if (accountId === 'acc-yt' && failYoutube) {
				return {
					error: { status: 500, detail: 'failed to save external comment setting' },
					response: new Response(null, { status: 500 })
				};
			}
			return {
				data: {
					setting: {
						social_account_id: accountId ?? 'acc-fb',
						supported: true,
						default_enabled_for_new: true,
						stored_exists: true,
						enabled: true,
						effective_enabled: true
					}
				},
				response: new Response()
			};
		});
		const onDone = vi.fn();

		render(AccountFeatureSetupDialog, {
			workspaceId: 'ws-1',
			accountIds: ['acc-fb', 'acc-yt'],
			accounts: [facebookAccount, youtubeAccount],
			onDone
		});

		await expect.element(page.getByTestId('feature-acc-fb-external-comments')).toBeVisible();
		await expect.element(page.getByTestId('feature-acc-yt-external-comments')).toBeVisible();

		await page.getByRole('button', { name: 'Save' }).click();
		await expect
			.element(
				page.getByText(
					/Your feature choices were saved, but external post comments could not be updated for StudioChannel\./
				)
			)
			.toBeVisible();
		const footer = page.elementLocator(document.querySelector('form')!);
		await expect.element(footer.getByRole('button', { name: 'Close' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
		expect(postSpy).toHaveBeenCalledTimes(1);
		expect(putSpy).toHaveBeenCalledTimes(2);
		expect(onDone).not.toHaveBeenCalled();

		failYoutube = false;
		await page.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => onDone.mock.calls.length).toBe(1);
		expect(postSpy).toHaveBeenCalledTimes(1);
		expect(putSpy).toHaveBeenCalledTimes(3);
		expect(putSpy).toHaveBeenLastCalledWith('/accounts/{account_id}/external-comments', {
			params: { path: { account_id: 'acc-yt' } },
			body: { enabled: true }
		});
	});

	it('skips the dialog without saving when Skip is clicked', async () => {
		mockAccountSetupGets([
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
		mockAccountSetupGets([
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
