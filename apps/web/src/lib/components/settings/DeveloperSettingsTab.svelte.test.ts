import { authQueryKeys } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { storeReauthGrant, takeReauthGrant } from '#lib/auth/reauth.ts';
import { authQueryAPI } from '#lib/query/auth.ts';
import { queryClient } from '#lib/query/client.ts';
import { developerQueryAPI } from '#lib/query/developer.ts';
import { externalApplicationQueryAPI } from '#lib/query/external-applications.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import DeveloperSettingsTab from './DeveloperSettingsTab.svelte';
import '../../../routes/layout.css';

const created_at = '2026-03-15T12:00:00Z';
const post = vi.spyOn(client, 'POST');
const panel = page.getByRole('dialog', { name: 'Create token' });

beforeEach(() => {
	vi.spyOn(developerQueryAPI, 'listAPITokens').mockResolvedValue([]);
	vi.spyOn(developerQueryAPI, 'listMCPActivity').mockResolvedValue([]);
	vi.spyOn(externalApplicationQueryAPI, 'listInstallations').mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	post.mockReset();
	queryClient.clear();
	takeReauthGrant('security.token.create');
	auth.setUser(null);
});

async function open(passwordUsable: boolean) {
	const user = {
		...userProfileDefaults,
		id: 'owner',
		username: 'owner',
		email: 'owner@example.com',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: passwordUsable,
		password_usable: passwordUsable,
		legal_acceptance_required: false,
		email_verified: true,
		created_at
	};
	await auth.setUser(user);
	vi.spyOn(authQueryAPI, 'getSecurityStatus').mockResolvedValue({
		user,
		totp_enabled: false,
		methods: [],
		passkeys: [],
		api_tokens: 0,
		connected_apps: 0
	});
	vi.spyOn(authQueryAPI, 'listOIDCIdentities').mockResolvedValue([
		{ id: 'work', provider_id: 'okta', provider_name: 'Okta', active: true, created_at }
	]);
	render(
		DeveloperSettingsTab,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

async function createForEveryWorkspace() {
	await panel.getByLabelText('Workspace access').click();
	await page.getByRole('option', { name: /All workspaces/ }).click();
	await panel.getByRole('button', { name: 'Create token' }).click();
}

const token = {
	token: 'op_secret',
	item: { id: 'token-1', name: 'OpenPost MCP', created_at, status: 'active' }
};

it('asks for the password before it creates a token', async () => {
	await page.viewport(320, 800);
	await open(true);
	queryClient.setQueryData(authQueryKeys.security(), { api_tokens: 0 });
	await page.getByRole('button', { name: 'Create token' }).click();
	await expect.element(panel.getByRole('button', { name: 'Create token' })).toBeDisabled();
	await panel.getByLabelText('Confirm with your password').fill('wrong');
	post.mockResolvedValueOnce({
		error: { detail: 'recent reauthentication is required' },
		response: new Response(null, { status: 401 })
	});
	await createForEveryWorkspace();
	await expect
		.element(panel.getByRole('alert'))
		.toHaveTextContent('Password verification failed. Check your password and try again.');

	await panel.getByLabelText('Confirm with your password').fill('current-password');
	post.mockResolvedValueOnce({ data: token, response: new Response() });
	await panel.getByRole('button', { name: 'Create token' }).click();
	await expect.element(page.getByLabelText('New API token')).toHaveValue('op_secret');
	// Security offers to end tokens with a password change once there is one.
	expect(queryClient.getQueryState(authQueryKeys.security())?.isInvalidated).toBe(true);
	expect(post).toHaveBeenCalledTimes(2);
	expect(post).toHaveBeenLastCalledWith('/api-tokens', {
		body: expect.objectContaining({ current_password: 'current-password' })
	});
});

it('sends someone without a password to their sign-in service before the form', async () => {
	await open(false);
	post.mockResolvedValue({ error: { detail: 'Okta is unavailable.' }, response: new Response() });
	await page.getByRole('button', { name: 'Create token' }).click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	await expect.element(panel).not.toBeInTheDocument();
	expect(post).toHaveBeenCalledExactlyOnceWith(
		'/auth/oidc/{provider_id}/reauth',
		expect.objectContaining({ params: { path: { provider_id: 'okta' } } })
	);
});

it('opens the form when they come back and uses their confirmation once', async () => {
	storeReauthGrant('security.token.create', 'confirmed');
	await open(false);
	await expect.element(panel).toBeVisible();
	await expect.element(panel.getByLabelText('Confirm with your password')).not.toBeInTheDocument();
	post.mockResolvedValue({ data: token, response: new Response() });
	await createForEveryWorkspace();
	await expect.element(page.getByLabelText('New API token')).toHaveValue('op_secret');
	expect(post).toHaveBeenCalledExactlyOnceWith('/api-tokens', {
		body: expect.objectContaining({ reauth_grant: 'confirmed', current_password: undefined })
	});
	expect(takeReauthGrant('security.token.create')).toBe('');
});
