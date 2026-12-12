import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import AccountManagement from './account-management.svelte';
import AccountSlackDialog from './account-slack-dialog.svelte';
import '../../routes/layout.css';

afterEach(() => {
	vi.restoreAllMocks();
	queryClient.clear();
});

function setupWorkspace(instanceAdmin = false) {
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
		is_admin: instanceAdmin,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: workspace.created_at
	});
	return workspace;
}

const links = {
	createWorkspaceHref: '/workspaces',
	billingHref: '/settings?tab=billing',
	mastodonCallbackHref: '/accounts/mastodon/callback',
	pixelfedCallbackHref: '/accounts/pixelfed/callback'
};

it('starts Google Business OAuth in the selected workspace', async () => {
	const workspace = setupWorkspace();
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
		links,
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

async function openInstagram({
	native = false,
	available = true,
	configured = false,
	serverKey = false
} = {}) {
	const workspace = setupWorkspace(available);
	const onConnected = vi.fn();
	const onAccountsChanged = vi.fn();
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [], response };
		if (path !== '/accounts/providers') throw new Error('Unexpected request');
		return {
			response,
			data: [
				{
					platform: 'instagram',
					display_name: 'Instagram',
					auth_mode: 'oauth',
					status: 'available',
					configured: native,
					configured_connection_modes: native ? ['instagram_login', 'oauth'] : [],
					readiness: {
						state: native ? 'healthy' : 'needs_configuration',
						connectable: native
					},
					...(available && {
						zernio_available: true,
						zernio_server_key: serverKey,
						zernio_configured: configured
					})
				}
			]
		};
	});
	render(AccountManagement, {
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onConnected,
		onAccountsChanged,
		connectOnly: true
	});
	await page
		.getByTestId('provider-card-instagram')
		.getByRole('button', { name: 'Connect', exact: true })
		.click();
	return { workspace, onConnected, onAccountsChanged };
}

const viaZernio = () =>
	page.getByRole('dialog').getByRole('button', { name: /Import from Zernio/ });
const findAccounts = () => page.getByRole('button', { name: 'Find accounts' });

it('keeps native Instagram sign-in options when Zernio is unavailable', async () => {
	await openInstagram({ native: true, available: false });
	await expect.element(page.getByRole('button', { name: /Continue with Instagram/ })).toBeEnabled();
	await expect.element(page.getByRole('button', { name: /Continue with Facebook/ })).toBeEnabled();
	await expect
		.element(page.getByRole('button', { name: /Import from Zernio/ }))
		.not.toBeInTheDocument();
});

it('keeps native Instagram sign-in first and all connection choices in view on a small phone', async () => {
	await page.viewport(320, 568);
	try {
		await openInstagram({ native: true });
		const dialog = page.getByRole('dialog', { name: 'Connect Instagram' });
		await expect.element(viaZernio()).toBeVisible();
		await expect
			.element(dialog.getByRole('button', { name: /Continue with Instagram/ }))
			.toHaveFocus();
		await expect
			.element(dialog.getByRole('button', { name: /Continue with Facebook/ }))
			.toBeEnabled();
		const panel = dialog.element();
		expect(panel.scrollHeight).toBeLessThanOrEqual(panel.clientHeight);
		expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
	} finally {
		await page.viewport(1280, 800);
	}
});

it('offers one workspace import alongside native Bluesky sign-in', async () => {
	const workspace = setupWorkspace(true);
	vi.spyOn(client, 'GET').mockImplementation(async (path) => ({
		response: new Response(),
		data:
			path === '/accounts'
				? []
				: [
						{
							platform: 'bluesky',
							display_name: 'Bluesky',
							auth_mode: 'app_password',
							configured: true,
							status: 'available',
							readiness: { state: 'healthy', connectable: true },
							zernio_available: true
						}
					]
	}));
	render(AccountManagement, {
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn(),
		connectOnly: true
	});
	const connect = page
		.getByTestId('provider-card-bluesky')
		.getByRole('button', { name: 'Connect' });
	await expect.element(connect).toBeVisible();
	await page.getByRole('button', { name: 'Import from Zernio', exact: true }).click();
	await expect.element(page.getByLabelText('Zernio API key')).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await connect.click();
	await expect.element(page.getByRole('dialog', { name: 'Connect Bluesky' })).toBeVisible();
});

it('imports selected accounts across networks with a single Zernio key and returns OpenPost IDs', async () => {
	const { workspace, onConnected } = await openInstagram();
	const instagram = {
		id: 'remote-1',
		platform: 'instagram',
		username: 'orchard',
		connected: false
	};
	const linkedin = { id: 'remote-2', platform: 'linkedin', username: 'orchard', connected: false };
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValueOnce({
			response: new Response(),
			data: {
				accounts: [
					instagram,
					linkedin,
					{ id: 'remote-3', platform: 'youtube', username: 'field', connected: false }
				]
			}
		})
		.mockResolvedValueOnce({
			response: new Response(),
			data: {
				accounts: [
					{ ...instagram, connected: true, social_account_id: 'local-1' },
					{ ...linkedin, connected: true, social_account_id: 'local-2' }
				]
			}
		});
	await viaZernio().click();
	await page.getByLabelText('Zernio API key').fill('test-key');
	await findAccounts().click();
	await page.getByRole('checkbox', { name: '@orchard, Instagram' }).click();
	await page.getByRole('checkbox', { name: 'orchard, LinkedIn' }).click();
	await page.getByRole('button', { name: 'Import selected' }).click();
	const credentials = { workspace_id: workspace.id, api_key: 'test-key' };
	expect(post).toHaveBeenNthCalledWith(
		1,
		'/accounts/zernio/discover',
		expect.objectContaining({ body: credentials })
	);
	expect(post).toHaveBeenNthCalledWith(
		2,
		'/accounts/zernio/import',
		expect.objectContaining({
			body: { ...credentials, account_ids: ['remote-1', 'remote-2'] }
		})
	);
	await expect.poll(() => onConnected.mock.calls).toEqual([[['local-1', 'local-2']]]);
});

it('uses the workspace server key without accepting a client credential and permits rotation', async () => {
	const { workspace } = await openInstagram({ serverKey: true });
	const account = {
		id: 'z1',
		platform: 'instagram',
		username: 'orchard',
		connected: true,
		social_account_id: 'imported'
	};
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValue({ response: new Response(), data: { accounts: [account] } });
	await viaZernio().click();
	await expect.element(page.getByText(/Your server provides the Zernio key/)).toBeVisible();
	await expect.element(page.getByLabelText('Zernio API key')).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Remove key' })).not.toBeInTheDocument();
	await findAccounts().click();
	await page.getByRole('checkbox', { name: /orchard/ }).click();
	await page.getByRole('button', { name: 'Import selected' }).click();
	expect(post.mock.calls).toEqual([
		[
			'/accounts/zernio/discover',
			expect.objectContaining({ body: { workspace_id: workspace.id } })
		],
		[
			'/accounts/zernio/import',
			expect.objectContaining({ body: { workspace_id: workspace.id, account_ids: ['z1'] } })
		]
	]);
});

it('reuses the saved key without sending a key field and hides raw discovery errors', async () => {
	const { workspace } = await openInstagram({ native: true, configured: true });
	await expect.element(page.getByRole('button', { name: /Continue with Instagram/ })).toBeEnabled();
	const post = vi
		.spyOn(client, 'POST')
		.mockRejectedValueOnce(new Error('secret-in-error'))
		.mockResolvedValueOnce({
			response: new Response(),
			data: {
				accounts: [
					{ id: 'existing', platform: 'instagram', username: 'orchard', connected: true },
					{ id: 'new', platform: 'linkedin', username: 'field', connected: false }
				]
			}
		})
		.mockResolvedValueOnce({
			response: new Response(),
			data: {
				accounts: [
					{
						id: 'new',
						platform: 'linkedin',
						username: 'field',
						connected: true,
						social_account_id: 'local'
					}
				]
			}
		});
	await viaZernio().click();
	await findAccounts().click();
	await expect.element(page.getByRole('alert')).toHaveTextContent(/Could not load accounts/);
	expect(document.body.textContent).not.toContain('secret-in-error');
	await findAccounts().click();
	await expect.element(page.getByRole('checkbox', { name: /orchard/ })).toBeDisabled();
	await page.getByRole('checkbox', { name: /field/ }).click();
	await page.getByRole('button', { name: 'Import selected' }).click();
	const savedKey = { workspace_id: workspace.id };
	expect(post.mock.calls).toEqual([
		['/accounts/zernio/discover', expect.objectContaining({ body: savedKey })],
		['/accounts/zernio/discover', expect.objectContaining({ body: savedKey })],
		[
			'/accounts/zernio/import',
			expect.objectContaining({ body: { ...savedKey, account_ids: ['new'] } })
		]
	]);
});

it('refreshes readiness after saved key rejection and explains account limits', async () => {
	await openInstagram({ configured: true });
	const get = vi.mocked(client.GET);
	get.mockClear();
	vi.spyOn(client, 'POST')
		.mockResolvedValueOnce({
			response: new Response(null, { status: 400 }),
			error: { detail: 'secret-in-error' }
		})
		.mockResolvedValueOnce({
			response: new Response(),
			data: {
				accounts: [{ id: 'remote', platform: 'instagram', username: 'orchard', connected: false }]
			}
		})
		.mockResolvedValueOnce({
			response: new Response(null, { status: 403 }),
			error: { code: 'social_account_limit', detail: 'secret-in-error' }
		});
	await viaZernio().click();
	await findAccounts().click();
	await expect.element(page.getByRole('alert')).toHaveTextContent(/Could not load accounts/);
	expect(get).toHaveBeenCalledWith('/accounts', expect.anything());
	await findAccounts().click();
	await page.getByRole('checkbox', { name: /orchard/ }).click();
	await page.getByRole('button', { name: 'Import selected' }).click();
	await expect
		.element(page.getByRole('alert'))
		.toHaveTextContent(/reached its social account limit/);
	expect(document.body.textContent).not.toContain('secret-in-error');
});

it('allows a replacement key to reimport a connected account and forgets it on close', async () => {
	const { workspace } = await openInstagram({ configured: true });
	const item = { id: 'remote-1', platform: 'instagram', username: 'orchard', connected: true };
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValueOnce({
			response: new Response(),
			data: { accounts: [item] }
		})
		.mockResolvedValueOnce({
			response: new Response(null, { status: 409 }),
			error: { detail: 'secret-in-error' }
		});
	await viaZernio().click();
	await page.getByRole('button', { name: 'Replace key' }).click();
	await page.getByLabelText('Zernio API key').fill('replacement');
	await findAccounts().click();
	await page.getByRole('checkbox', { name: /orchard/ }).click();
	await page.getByRole('button', { name: 'Import selected' }).click();
	const credentials = { workspace_id: workspace.id, api_key: 'replacement' };
	expect(post.mock.calls).toEqual([
		['/accounts/zernio/discover', expect.objectContaining({ body: credentials })],
		[
			'/accounts/zernio/import',
			expect.objectContaining({ body: { ...credentials, account_ids: ['remote-1'] } })
		]
	]);
	await expect.element(page.getByRole('alert')).toHaveTextContent(/Use a key for the same Zernio/);
	expect(document.body.textContent).not.toContain('secret-in-error');
	await page.getByRole('button', { name: 'Close', exact: true }).click();
	await page
		.getByTestId('provider-card-instagram')
		.getByRole('button', { name: 'Connect', exact: true })
		.click();
	await viaZernio().click();
	await page.getByRole('button', { name: 'Replace key' }).click();
	await expect.element(page.getByLabelText('Zernio API key')).toHaveValue('');
});

it('confirms workspace key removal even without active accounts', async () => {
	const { workspace, onAccountsChanged, onConnected } = await openInstagram({
		configured: true
	});
	const remove = vi.spyOn(client, 'DELETE').mockResolvedValue({
		response: new Response(null, { status: 204 }),
		data: undefined
	});
	await viaZernio().click();
	await page.getByRole('button', { name: 'Remove key' }).click();
	const confirmation = page.getByRole('dialog', {
		name: 'Remove the Zernio API key?'
	});
	await expect.element(confirmation).toHaveTextContent(/disconnects every account/);
	expect(remove).not.toHaveBeenCalled();
	await confirmation.getByRole('button', { name: 'Remove key' }).click();
	await expect.poll(() => onAccountsChanged.mock.calls.length).toBe(1);
	expect(remove).toHaveBeenCalledWith('/accounts/zernio', {
		params: { query: { workspace_id: workspace.id } }
	});
	expect(onConnected).not.toHaveBeenCalled();
});

async function renderImportedAccount(
	instanceAdmin: boolean,
	platform = 'instagram',
	verified = true
) {
	const workspace = setupWorkspace(instanceAdmin);
	const account = {
		id: 'local',
		slug: 'orchard',
		platform,
		account_username: 'orchard',
		publishing_backend: 'zernio',
		capability_checked_at: verified ? '2026-12-10T12:00:00Z' : undefined,
		is_active: true,
		grant_destination_count: 1
	};
	const get = vi.spyOn(client, 'GET').mockImplementation(async (path) => ({
		response: new Response(),
		data:
			path === '/accounts'
				? [account]
				: path === '/account-features'
					? [
							{
								feature: 'analytics',
								social_account_id: account.id,
								supported: true,
								availability: 'available',
								stored_exists: false,
								effective_enabled: false
							}
						]
					: [
							{
								platform,
								display_name: platform,
								auth_mode: 'oauth',
								status: 'available',
								configured: true,
								zernio_configured: instanceAdmin,
								zernio_available: instanceAdmin
							}
						]
	}));
	const remove = vi.spyOn(client, 'DELETE').mockResolvedValue({
		response: new Response(null, { status: 204 }),
		data: undefined
	});
	render(AccountManagement, {
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});
	const card = page.getByTestId('account-card-local');
	await expect
		.element(card)
		.toHaveTextContent(platform === 'x' ? 'X via Zernio' : 'Instagram via Zernio');
	const actions = card.getByRole('button', { name: /Actions for/ });
	return { get, remove, actions, card };
}

it('offers a connection repair only to the instance admin after a Zernio rejection', async () => {
	const { card } = await renderImportedAccount(true, 'instagram', false);
	await card.getByRole('button', { name: 'Reconnect account' }).click();
	await expect.element(page.getByRole('button', { name: 'Replace key' })).toBeVisible();
});

it('tells workspace admins who can restore a rejected connection without exposing key actions', async () => {
	const { card } = await renderImportedAccount(false, 'instagram', false);
	await expect.element(card).toHaveTextContent(/Ask an instance admin to reconnect/);
	await expect
		.element(card.getByRole('button', { name: 'Reconnect account' }))
		.not.toBeInTheDocument();
});

it('lets a workspace admin inspect an imported account without disconnecting it', async () => {
	const { actions } = await renderImportedAccount(false);
	await actions.click();
	await expect
		.element(page.getByRole('button', { name: /Import from Zernio/ }))
		.not.toBeInTheDocument();
	await expect.element(page.getByRole('menuitem', { name: 'Account details' })).toBeVisible();
	await expect
		.element(page.getByRole('menuitem', { name: /Disconnect|Remove/ }))
		.not.toBeInTheDocument();
});

it('keeps individual Zernio disconnect separate from key removal and native settings', async () => {
	const { get, remove, actions } = await renderImportedAccount(true, 'x');
	await actions.click();
	await expect
		.element(page.getByRole('menuitem', { name: 'Manage X messaging' }))
		.not.toBeInTheDocument();
	await page.getByRole('menuitem', { name: 'Account details' }).click();
	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	await expect
		.element(drawer.getByRole('button', { name: /Refresh profile/ }))
		.not.toBeInTheDocument();
	await expect.element(drawer.getByText('Optional features')).toBeVisible();
	await expect.element(drawer.getByText('Analytics', { exact: true })).toBeVisible();
	expect(get).toHaveBeenCalledWith(
		'/account-features',
		expect.objectContaining({
			params: {
				query: {
					workspace_id: 'workspace-google-business',
					account_ids: 'local'
				}
			}
		})
	);
	await drawer.getByRole('button', { name: 'Cancel' }).click();
	await actions.click();
	await page.getByRole('menuitem', { name: 'Disconnect this destination' }).click();
	const confirmation = page.getByRole('dialog', { name: /Disconnect/ });
	await expect.element(confirmation).toHaveTextContent(/keeps its Zernio key/);
	await confirmation.getByRole('button', { name: 'Disconnect this destination' }).click();
	expect(remove).toHaveBeenCalledWith('/accounts/{account_id}', {
		params: { path: { account_id: 'local' } }
	});
});

it('passes the first-channel composer continuation to Accounts', async () => {
	const workspace = setupWorkspace(true);
	const onConnected = vi.fn();
	vi.spyOn(client, 'POST').mockResolvedValueOnce({
		data: { account_ids: ['channel-1'], workspace_id: workspace.id, open_fresh_composer: true },
		response: new Response()
	});
	render(AccountSlackDialog, {
		workspaceID: workspace.id,
		isCurrent: () => true,
		onClose: vi.fn(),
		onConnected
	});
	await page.getByLabelText('Channel ID').fill('C0123456789');
	await page.getByLabelText('Slack bot token').fill('xoxb-fake');
	await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click();
	await vi.waitFor(() =>
		expect(onConnected).toHaveBeenCalledWith({
			workspaceID: workspace.id,
			accountIDs: ['channel-1'],
			openFreshComposer: true
		})
	);
});

it('connects one Slack channel without reflecting errors containing a bot token', async () => {
	const workspace = setupWorkspace(true);
	const onConnected = vi.fn();
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [], response };
		if (path !== '/accounts/providers') throw new Error('Unexpected request');
		return {
			data: [
				{
					platform: 'slack',
					display_name: 'Slack',
					auth_mode: 'bot',
					status: 'available',
					configured: true,
					readiness: { state: 'healthy', connectable: true }
				}
			],
			response
		};
	});
	const post = vi
		.spyOn(client, 'POST')
		.mockRejectedValueOnce(new Error('xoxb-fake'))
		.mockResolvedValueOnce({
			data: { account_ids: ['channel-1'], workspace_id: workspace.id, open_fresh_composer: true },
			response: new Response()
		});
	render(AccountManagement, {
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn(),
		onConnected,
		connectOnly: true
	});
	await page
		.getByTestId('provider-card-slack')
		.getByRole('button', { name: 'Connect', exact: true })
		.click();
	await page.getByLabelText('Channel ID').fill('C0123456789');
	const token = page.getByLabelText('Slack bot token');
	await expect.element(token).toHaveAttribute('type', 'password');
	await token.fill('xoxb-fake');
	const submit = page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true });
	await submit.click();
	await expect.element(page.getByText(/Check the bot token/)).toBeVisible();
	await expect.element(page.getByText('xoxb-fake')).not.toBeInTheDocument();
	await submit.click();
	expect(post).toHaveBeenLastCalledWith(
		'/accounts/slack/channel',
		expect.objectContaining({
			body: { channel_id: 'C0123456789', bot_token: 'xoxb-fake', workspace_id: workspace.id },
			cache: 'no-store'
		})
	);
	await vi.waitFor(() => expect(onConnected).toHaveBeenCalledWith(['channel-1']));
});
