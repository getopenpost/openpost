import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import AccountManagement from './account-management.svelte';

afterEach(() => {
	vi.restoreAllMocks();
	queryClient.clear();
});

it('starts Google Business OAuth in the selected workspace', async () => {
	const workspace = {
		id: 'workspace-google-business',
		name: 'Google Business test',
		avatar_url: '',
		color: '',
		created_at: '2026-09-01T10:00:00Z',
		organization_id: '',
		organization_name: '',
		organization_role: 'owner',
		role: 'admin',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		sso_required: false,
		sso_authenticated: true,
		sso_identity_linked: true,
		review_only_access: false
	} satisfies Workspace;
	auth.setUser({
		...userProfileDefaults,
		id: 'google-business-user',
		email: 'google-business@example.com',
		username: 'google-business',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: workspace.created_at
	});
	const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=test-state';
	const get = vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		switch (path) {
			case '/accounts':
				return { data: [], response };
			case '/accounts/providers':
				return {
					data: [
						{
							platform: 'googlebusiness',
							display_name: 'Google Business',
							auth_mode: 'oauth',
							configured: true,
							status: 'available',
							readiness: { state: 'healthy', connectable: true }
						}
					],
					response
				};
			case '/accounts/{platform}/auth-url':
				return { data: { url }, response };
			default:
				throw new Error(`Unexpected account endpoint: ${path}`);
		}
	});
	const onContinue = vi.fn();

	render(AccountManagement, {
		workspace,
		workspaces: [workspace],
		links: {
			createWorkspaceHref: '/workspaces',
			billingHref: '/settings?tab=billing',
			mastodonCallbackHref: '/accounts/mastodon/callback',
			pixelfedCallbackHref: '/accounts/pixelfed/callback'
		},
		onContinue,
		onAccountsChanged: vi.fn(),
		connectOnly: true
	});

	await page
		.getByTestId('provider-card-googlebusiness')
		.getByRole('button', { name: 'Connect', exact: true })
		.click();
	const dialog = page.getByRole('dialog', { name: 'Connect Google Business' });
	await expect.element(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Continue to Google Business' }).click();

	expect(get).toHaveBeenCalledWith(
		'/accounts/{platform}/auth-url',
		expect.objectContaining({
			params: {
				path: { platform: 'googlebusiness' },
				query: expect.objectContaining({ workspace_id: workspace.id })
			}
		})
	);
	await expect
		.poll(() => onContinue.mock.calls)
		.toEqual([[{ kind: 'external-oauth', url, workspaceID: workspace.id }]]);
});
