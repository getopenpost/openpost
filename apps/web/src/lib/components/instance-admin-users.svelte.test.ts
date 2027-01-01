import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import Users from './instance-admin-users.svelte';
import Configuration from './instance-configuration.svelte';
import '../../routes/layout.css';

const admin = {
	...userProfileDefaults,
	id: 'operator',
	username: 'operator',
	email: 'operator@example.com',
	public_profile_enabled: false,
	is_admin: true,
	is_managed: false,
	has_password: true,
	legal_acceptance_required: false,
	email_verified: true,
	created_at: '2026-03-15T12:00:00Z'
};
const user = {
	id: 'customer+1',
	display_name: 'Aleksandra Wiśniewska-Kowalczyk',
	email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
	is_admin: false,
	plan_ids: ['founder'],
	avatar_url: '',
	last_active_at: '',
	organization_count: 2,
	workspace_count: 4,
	social_account_count: 12,
	publication_count: 1284,
	created_at: admin.created_at
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	auth.setUser(null);
	document.querySelector('meta[name="openpost-edition"]')?.remove();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
	document.documentElement.classList.remove('dark');
});

function mountUsers() {
	vi.spyOn(client, 'GET').mockResolvedValue({
		response: new Response(),
		data: { users: [user], total: 1, total_pages: 1, page: 1, per_page: 25 }
	});
	render(Users, {}, { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } });
}

async function cloudOwner() {
	const meta = document.createElement('meta');
	meta.name = 'openpost-edition';
	meta.content = 'cloud';
	document.head.append(meta);
	await auth.setUser({ ...admin, is_cloud_owner: true });
}

it('keeps the local directory and provisioning independent of plans', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '20px';
	document.documentElement.dir = 'rtl';
	await auth.setUser(admin);
	const post = vi.fn().mockResolvedValue({
		response: new Response(),
		data: { email: 'jo@example.com' }
	});
	vi.spyOn(client, 'POST').mockImplementation(post);
	mountUsers();
	await expect.element(page.getByRole('button', { name: /Impersonate Aleksandra/ })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	expect(page.getByRole('columnheader', { name: 'Plan' }).query()).toBeNull();
	expect(page.getByLabelText(/Change plan for/).query()).toBeNull();
	await page.getByRole('button', { name: 'Create account' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabelText('Email').fill('jo@example.com');
	expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth + 1);
	await dialog.getByRole('button', { name: 'Generate' }).click();
	expect(dialog.getByText('Plan', { exact: true }).query()).toBeNull();
	await dialog.getByRole('button', { name: 'Create account' }).click();
	await expect.element(dialog.getByText('Account created')).toBeVisible();
	expect(post).toHaveBeenCalledTimes(1);
	expect(post.mock.calls[0][0]).toBe('/admin/users');
	expect(JSON.parse(JSON.stringify(post.mock.calls[0][1].body))).toEqual({
		email: 'jo@example.com',
		password: expect.any(String)
	});
});

it('links only the Cloud owner to the exact customer and drops the link on revocation', async () => {
	await page.viewport(390, 844);
	document.documentElement.classList.add('dark');
	await cloudOwner();
	mountUsers();
	await expect.element(page.getByText('Solo')).toBeVisible();
	const link = page.getByRole('link', { name: /Change plan for Aleksandra/ });
	await expect
		.element(link)
		.toHaveAttribute('href', '/settings?tab=owner&section=customers&user=customer%2B1');
	await page.viewport(1440, 820);
	link.element().focus();
	await expect.element(link).toHaveFocus();
	await auth.setUser({ ...admin, is_cloud_owner: false });
	await expect.element(link).not.toBeInTheDocument();
	await expect.element(page.getByText('Solo')).toBeVisible();
});

function mockSettings() {
	const settings = [
		{
			key: 'OPENPOST_SUPPORT_EMAIL',
			group: 'accounts',
			type: 'email',
			label: 'Support email',
			editable: true,
			value: 'team@example.com',
			source: 'default'
		},
		{
			key: 'OPENPOST_UPDATE_CHECK_ENABLED',
			group: 'accounts',
			type: 'boolean',
			label: 'Release checks',
			editable: true,
			value: 'true',
			source: 'default'
		},
		{
			key: 'OPENPOST_PADDLE_API_KEY',
			group: 'billing',
			label: 'Paddle API key',
			secret: true,
			editable: true,
			source: 'default'
		}
	];
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockImplementation(async (path: string) => ({
			response: new Response(),
			data: path === '/admin/instance-settings' ? { settings } : []
		}))
	);
	return settings;
}

it('keeps local release checks editable without offering billing even with an older registry', async () => {
	await page.viewport(320, 800);
	await auth.setUser(admin);
	const settings = mockSettings();
	const save = vi.fn().mockResolvedValue({ response: new Response(), data: { settings } });
	vi.spyOn(client, 'PUT').mockImplementation(save);
	render(Configuration, { active: true });
	await expect.element(page.getByText('Release checks', { exact: true })).toBeVisible();
	expect(page.getByRole('tab', { name: 'Billing' }).query()).toBeNull();
	await page.getByRole('checkbox').click();
	await page.getByRole('button', { name: 'Save configuration' }).click();
	await vi.waitFor(() =>
		expect(save).toHaveBeenCalledWith('/admin/instance-settings', {
			body: {
				settings: [{ key: 'OPENPOST_UPDATE_CHECK_ENABLED', value: 'false' }]
			}
		})
	);
});

it('drops pending billing edits when a Cloud owner loses access and keeps account settings available', async () => {
	await page.viewport(390, 844);
	await cloudOwner();
	mockSettings();
	render(Configuration, { active: true });
	await page.getByRole('tab', { name: 'Billing' }).click();
	await page.getByLabelText('Paddle API key').fill('sample-key');
	await expect.element(page.getByRole('button', { name: 'Save configuration' })).toBeVisible();
	await auth.setUser({ ...admin, is_cloud_owner: false });
	await expect.element(page.getByLabelText('Support email')).toBeVisible();
	expect(page.getByRole('tab', { name: 'Billing' }).query()).toBeNull();
	expect(page.getByRole('button', { name: 'Save configuration' }).query()).toBeNull();
	expect(page.getByText('Release checks', { exact: true }).query()).toBeNull();
});

it('shows provider app fingerprints and environment cleanly across narrow RTL and desktop widths', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '20px';
	document.documentElement.dir = 'rtl';
	await auth.setUser(admin);
	const googleFingerprint = `sha256:${'a'.repeat(64)}`;
	const telegramFingerprint = `sha256:${'d'.repeat(64)}`;
	const mastodonFingerprint = `sha256:${'b'.repeat(64)}`;
	const instanceFingerprint = `sha256:${'c'.repeat(64)}`;
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockImplementation(async (path: string) => ({
			response: new Response(),
			data:
				path === '/admin/instance-settings'
					? { settings: [] }
					: [
							{
								id: 'environment:googlebusiness',
								provider: 'googlebusiness',
								connection_mode: 'oauth',
								client_id: '1234567890-google-client.apps.googleusercontent.com',
								redirect_uri: 'https://post.example.com/api/v1/accounts/googlebusiness/callback',
								is_active: true,
								secret_configured: true,
								bot_token_configured: false,
								webhook_secret_configured: false,
								app_fingerprint: googleFingerprint,
								provider_environment: 'development',
								created_at: '',
								updated_at: '',
								source: 'environment',
								editable: false,
								deletable: false,
								shadowed_by_environment: false
							},
							{
								id: 'environment:telegram',
								provider: 'telegram',
								connection_mode: 'bot',
								client_id: '',
								bot_username: 'openpost_bot',
								is_active: true,
								secret_configured: false,
								bot_token_configured: true,
								webhook_secret_configured: true,
								app_fingerprint: telegramFingerprint,
								provider_environment: 'development',
								created_at: '',
								updated_at: '',
								source: 'environment',
								editable: false,
								deletable: false,
								shadowed_by_environment: false
							},
							{
								id: 'db-mastodon',
								provider: 'mastodon',
								connection_mode: 'oauth_oob',
								client_id: 'mastodon-client',
								instance_url: 'https://mastodon.example',
								is_active: true,
								secret_configured: true,
								bot_token_configured: false,
								webhook_secret_configured: false,
								app_fingerprint: mastodonFingerprint,
								instance_fingerprint: instanceFingerprint,
								provider_environment: 'development',
								created_at: '2026-03-15T12:00:00Z',
								updated_at: '2026-03-15T12:00:00Z',
								source: 'database',
								editable: true,
								deletable: true,
								shadowed_by_environment: false
							}
						]
		}))
	);

	render(Configuration, { active: true });
	await page.getByRole('tab', { name: 'Provider apps' }).click();
	await expect.element(page.getByText('Google Business', { exact: true })).toBeVisible();
	await expect.element(page.getByText('@openpost_bot', { exact: true })).toBeVisible();
	await expect.element(page.getByText('development', { exact: true })).toBeVisible();
	await expect.element(page.getByText(googleFingerprint, { exact: true })).toBeVisible();
	await expect.element(page.getByText(instanceFingerprint, { exact: true })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);

	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
	await page.viewport(390, 844);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);

	await page.viewport(1440, 900);
	const copyGoogle = page.getByRole('button', { name: 'Copy fingerprint' }).first();
	copyGoogle.element().focus();
	await expect.element(copyGoogle).toHaveFocus();
	await copyGoogle.click();
	expect(writeText).toHaveBeenCalledWith(googleFingerprint);
	await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible();

	document.documentElement.classList.add('dark');
	await page.getByRole('button', { name: 'Copy instance fingerprint' }).click();
	expect(writeText).toHaveBeenCalledWith(instanceFingerprint);
});
