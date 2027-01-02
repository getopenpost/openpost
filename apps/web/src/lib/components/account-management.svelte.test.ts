import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { externalCommentSettingsQueryKeys } from '@openpost/query-catalog';
import { client, type Workspace } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import AccountsPage from '../../routes/accounts/+page.svelte';
import AccountManagement from './account-management.svelte';
import { Toaster } from '@openpost/ui/components/sonner';
import '../../routes/layout.css';

// A shallow navigation updates page.shallow while page.url remains the loaded URL.
type AccountRoute = {
	url: URL;
	shallow: { url: URL } | null;
};
const route = vi.hoisted((): AccountRoute => ({
	url: new URL('https://app.example/accounts'),
	shallow: null
}));
const navigate = vi.hoisted(() =>
	vi.fn(async (href: string, options?: { shallow?: boolean }) => {
		await Promise.resolve();
		if (options?.shallow) route.shallow = { url: new URL(href, route.url) };
		else route.url = new URL(href, route.url);
	})
);
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({ page: route }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto: navigate }));

const renderAccounts = (props: ComponentProps<typeof AccountManagement>) =>
	render(AccountManagement, props, {
		wrapper: QueryClientProvider,
		wrapperProps: { client: queryClient }
	});

afterEach(() => {
	cleanup();
	workspaceCtx.currentWorkspace = null;
	route.shallow = null;
	navigate.mockClear();
	vi.restoreAllMocks();
	queryClient.clear();
});

async function setupWorkspace(instanceAdmin = false) {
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
	await auth.setUser({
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

it.each([
	{
		platform: 'googlebusiness',
		display_name: 'Google Business',
		url: 'https://accounts.google.com/o/oauth2/v2/auth?state=test-state'
	},
	{
		platform: 'snapchat',
		display_name: 'Snapchat',
		description: 'Connect a Public Profile to post one 9:16 JPEG per Story.',
		connection_modes: ['oauth'],
		capabilities: ['Image Stories', 'Scheduling'],
		url: 'https://accounts.snapchat.com/login/oauth2/authorize?scope=snapchat-profile-api&state=test-state'
	}
])('starts $display_name OAuth in the selected workspace', async ({ url, ...provider }) => {
	const workspace = await setupWorkspace();
	const get = vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		switch (path) {
			case '/accounts':
				return { data: [], response };
			case '/accounts/providers':
				return {
					data: [
						{
							...provider,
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

	renderAccounts({
		workspace,
		workspaces: [workspace],
		links,
		onContinue,
		onAccountsChanged: vi.fn(),
		connectOnly: true
	});

	await page
		.getByTestId(`provider-card-${provider.platform}`)
		.getByRole('button', { name: `Connect ${provider.display_name}`, exact: true })
		.click();
	// Only a network with something to know first asks before handing over to its own sign-in.
	if (provider.description) {
		const dialog = page.getByRole('dialog', { name: `Connect ${provider.display_name}` });
		await expect.element(dialog.getByText(provider.description)).toBeVisible();
		await dialog.getByRole('button', { name: `Continue to ${provider.display_name}` }).click();
	} else {
		await expect.poll(() => onContinue.mock.calls.length).toBe(1);
		expect(page.getByRole('dialog').query()).toBeNull();
	}

	await expect.poll(() => onContinue.mock.calls.length).toBe(1);
	expect(get).toHaveBeenCalledWith(
		'/accounts/{platform}/auth-url',
		expect.objectContaining({
			params: {
				path: { platform: provider.platform },
				query: expect.objectContaining({ workspace_id: workspace.id })
			}
		})
	);
	await expect
		.poll(() => onContinue.mock.calls)
		.toEqual([[{ kind: 'external-oauth', url, workspaceID: workspace.id }]]);
});

async function openNetwork({
	platform = 'instagram',
	instanceAdmin = false,
	authMode = 'oauth',
	native = false,
	available = true,
	managed = false,
	readiness = native || managed ? 'healthy' : 'needs_configuration',
	refusal
}: {
	platform?: string;
	instanceAdmin?: boolean;
	authMode?: string;
	native?: boolean;
	available?: boolean;
	managed?: boolean;
	readiness?: string;
	refusal?: components['schemas']['ErrorModel'];
} = {}) {
	const workspace = { ...(await setupWorkspace(instanceAdmin)), can_edit: false };
	const onContinue = vi.fn();
	const onConnected = vi.fn();
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [], response };
		if (path === '/accounts/{platform}/auth-url') {
			if (refusal) return { error: refusal, response: new Response(null, refusal) };
			return { data: { url: 'https://native.example/login' }, response };
		}
		if (path !== '/accounts/providers') throw new Error('Unexpected request');
		return {
			response,
			data: [
				{
					platform,
					auth_mode: authMode,
					status: native || managed ? 'available' : readiness,
					configured: native || managed,
					configured_connection_modes: native ? ['instagram_login', 'oauth'] : [],
					readiness: { state: readiness, connectable: native || managed },
					zernio_managed: managed,
					zernio_available: available
				}
			]
		};
	});
	renderAccounts({
		workspace,
		workspaces: [workspace],
		links,
		onContinue,
		onConnected,
		onAccountsChanged: vi.fn(),
		connectOnly: true
	});
	await page
		.getByTestId(`provider-card-${platform}`)
		.getByRole('button', { name: /^Connect / })
		.click();
	return { workspace, onContinue, onConnected };
}

const viaZernio = () =>
	page.getByRole('dialog').getByRole('button', { name: /Continue with Zernio/ });

it.each(['mastodon', 'pixelfed'])(
	'asks for the %s server first on direct connections',
	async (platform) => {
		const { onContinue, workspace } = await openNetwork({
			platform,
			authMode: 'oauth_oob',
			native: true,
			available: false
		});
		const dialog = page.getByRole('dialog');
		const server = dialog.getByRole('textbox', { name: 'Server address' });
		await expect.element(server).toBeVisible();
		const instanceURL = 'social.northwind-industries.example';
		await server.fill(instanceURL);
		await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
		await expect
			.poll(() => onContinue.mock.calls)
			.toEqual([
				[
					{
						kind: 'external-oauth',
						url: 'https://native.example/login',
						workspaceID: workspace.id,
						fediverse: { provider: platform, instanceURL }
					}
				]
			]);
	}
);

it('keeps the Mastodon connection choice before asking for a server', async () => {
	await openNetwork({ platform: 'mastodon', authMode: 'oauth_oob', native: true });
	await expect.element(viaZernio()).toBeVisible();
	await page.getByRole('button', { name: 'Continue to Mastodon' }).click();
	await expect.element(page.getByRole('textbox', { name: 'Server address' })).toBeVisible();
});

it.each(['tiktok', 'facebook', 'threads', 'slack', 'whatsapp'])(
	'starts managed %s sign-in directly from Connect',
	async (platform) => {
		const url = 'https://login.example/sign-in';
		const post = vi
			.spyOn(client, 'POST')
			.mockResolvedValue({ data: { auth_url: url }, response: new Response() });
		const { workspace, onContinue } = await openNetwork({
			platform,
			managed: true,
			authMode: 'zernio'
		});
		await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
		expect(post).toHaveBeenCalledWith(
			'/accounts/zernio/connect',
			expect.objectContaining({ body: { workspace_id: workspace.id, platform } })
		);
		await expect
			.poll(() => onContinue.mock.calls)
			.toEqual([[{ kind: 'external-oauth', url, workspaceID: workspace.id }]]);
	}
);

it('keeps the Telegram code private while the bot confirms a managed channel', async () => {
	await page.viewport(320, 568);
	try {
		const telegram = {
			bot_username: 'LateScheduleBot',
			code: 'ZRN-DEMO42',
			state: 'claim-state',
			expires_at: new Date(Date.now() + 900000).toISOString()
		};
		const post = vi
			.spyOn(client, 'POST')
			.mockResolvedValueOnce({ data: { auth_url: '', telegram }, response: new Response() })
			.mockResolvedValueOnce({
				error: { code: 'zernio_pending' },
				response: new Response(null, { status: 409 })
			})
			.mockResolvedValueOnce({
				data: { workspace_id: 'workspace-google-business', account_ids: ['channel'] },
				response: new Response()
			});
		const { onContinue, onConnected } = await openNetwork({
			platform: 'telegram',
			managed: true,
			authMode: 'zernio'
		});
		const dialog = page.getByRole('dialog', { name: 'Connect Telegram' });
		await expect.element(dialog.getByText(telegram.code)).toBeVisible();
		expect(dialog.getByRole('link').element().getAttribute('href')).toBe(
			'https://t.me/LateScheduleBot'
		);
		const check = dialog.getByRole('button', { name: 'Check connection' });
		await check.click();
		await expect.element(dialog.getByText(/still waiting/i)).toBeVisible();
		expect(onConnected).not.toHaveBeenCalled();
		const panel = dialog.element();
		expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
		await check.click();
		await expect.poll(() => onConnected.mock.calls).toEqual([[['channel']]]);
		expect(post).toHaveBeenLastCalledWith('/accounts/zernio/complete', {
			body: { state: telegram.state },
			cache: 'no-store'
		});
		expect(JSON.stringify(post.mock.calls)).not.toContain(telegram.code);
		expect(onContinue).not.toHaveBeenCalled();
		await expect.element(dialog).not.toBeInTheDocument();
	} finally {
		await page.viewport(1280, 800);
	}
});

it.each(['Instagram', 'Facebook'])('connects managed Instagram with %s Login', async (network) => {
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { auth_url: 'https://login.example/sign-in' },
		response: new Response()
	});
	const { workspace } = await openNetwork({
		managed: true,
		authMode: 'zernio',
		instanceAdmin: true
	});
	const dialog = page.getByRole('dialog', { name: 'Connect Instagram' });
	await expect.element(dialog).toBeVisible();
	expect(dialog.element().textContent).not.toContain('Zernio');
	expect(dialog.element().textContent).not.toContain('tester invite');
	await dialog.getByRole('button', { name: new RegExp(`Continue with ${network}`) }).click();
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/connect',
		expect.objectContaining({
			body: {
				workspace_id: workspace.id,
				platform: 'instagram',
				...(network === 'Facebook' && { login_method: 'facebook_login' })
			}
		})
	);
});

it('explains a rate limit while connecting a managed account', async () => {
	await render(Toaster);
	vi.spyOn(client, 'POST').mockResolvedValue({
		error: { status: 429 },
		response: new Response(null, { status: 429 })
	});
	await openNetwork({ managed: true, authMode: 'zernio' });
	await page.getByRole('button', { name: /Continue with Instagram/ }).click();
	await expect.element(page.getByText(/Too many requests/)).toBeVisible();
});

it('offers a larger plan when this one has no room for another account', async () => {
	await render(Toaster);
	workspaceCtx.currentWorkspace = await setupWorkspace();
	await openNetwork({
		platform: 'x',
		native: true,
		available: false,
		refusal: {
			type: 'about:blank',
			status: 402,
			code: 'social_account_limit',
			detail: 'This workspace has used every social account in its plan.'
		}
	});
	await expect
		.element(page.getByText('This workspace has used every social account in its plan.'))
		.toBeVisible();
	await page.getByRole('button', { name: 'Open billing' }).click();
	expect(navigate).toHaveBeenCalledWith(links.billingHref);
});

it('keeps native Instagram sign-in options when Zernio is unavailable', async () => {
	await openNetwork({ native: true, available: false, instanceAdmin: true });
	await expect.element(page.getByText(/tester invite/)).toBeVisible();
	await expect.element(page.getByRole('button', { name: /Continue with Instagram/ })).toBeEnabled();
	await expect.element(page.getByRole('button', { name: /Continue with Facebook/ })).toBeEnabled();
	await expect
		.element(page.getByRole('button', { name: /Continue with Zernio/ }))
		.not.toBeInTheDocument();
});

it('keeps native Instagram sign-in first and all connection choices in view on a small phone', async () => {
	await page.viewport(320, 528);
	try {
		await openNetwork({ native: true });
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

it.each([
	{ platform: 'instagram', authMode: 'oauth', readiness: 'needs_configuration' },
	{ platform: 'linkedin', authMode: 'oauth', readiness: 'disabled' },
	{ platform: 'slack', authMode: 'zernio', readiness: 'healthy' },
	{ platform: 'whatsapp', authMode: 'zernio', readiness: 'healthy' }
])('lets a member sign in to $platform through Zernio without key access', async (network) => {
	const url = 'https://login.example/authorize';
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { auth_url: url },
		response: new Response()
	});
	const { workspace, onContinue, onConnected } = await openNetwork({
		...network,
		native: network.readiness === 'healthy'
	});
	await expect
		.element(page.getByRole('button', { name: /Set up Zernio|Manage Zernio|Continue to / }))
		.not.toBeInTheDocument();
	await viaZernio().click();
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/connect',
		expect.objectContaining({
			body: { workspace_id: workspace.id, platform: network.platform }
		})
	);
	await expect
		.poll(() => onContinue.mock.calls)
		.toEqual([
			[
				{
					kind: 'external-oauth',
					url,
					workspaceID: workspace.id
				}
			]
		]);
	expect(onConnected).not.toHaveBeenCalled();
});

it('offers Facebook Login for an Instagram account originally linked that way through Zernio', async () => {
	const { workspace } = await openNetwork();
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValue({ data: { auth_url: 'https://login.example/' }, response: new Response() });
	await page
		.getByRole('button', { name: 'Use Facebook Login through Zernio' })
		.click({ timeout: 1000 });
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/connect',
		expect.objectContaining({
			body: { workspace_id: workspace.id, platform: 'instagram', login_method: 'facebook_login' }
		})
	);
});

it.each([
	['linkedin', 'LinkedIn'],
	['tiktok', 'TikTok']
])('offers direct %s sign-in alongside Zernio', async (platform, name) => {
	const { onContinue } = await openNetwork({ platform, native: true });
	await expect.element(viaZernio()).toBeEnabled();
	await page.getByRole('button', { name: 'Continue to ' + name }).click();
	await expect.poll(() => onContinue.mock.calls[0]?.[0].url).toBe('https://native.example/login');
});

it('keeps native Instagram OAuth independent of the Zernio choice', async () => {
	const post = vi.spyOn(client, 'POST').mockRejectedValue(new Error('Unexpected request'));
	const { workspace, onContinue } = await openNetwork({ native: true });
	await page.getByRole('button', { name: /Continue with Instagram/ }).click();
	await expect
		.poll(() => onContinue.mock.calls)
		.toEqual([
			[
				{
					kind: 'external-oauth',
					url: 'https://native.example/login',
					workspaceID: workspace.id
				}
			]
		]);
	expect(client.GET).toHaveBeenCalledWith(
		'/accounts/{platform}/auth-url',
		expect.objectContaining({
			params: {
				path: { platform: 'instagram' },
				query: { workspace_id: workspace.id, connection_mode: 'instagram_login' }
			}
		})
	);
	expect(post).not.toHaveBeenCalled();
});

it('keeps Bluesky on its native app password flow', async () => {
	await openNetwork({
		platform: 'bluesky',
		authMode: 'app_password',
		native: true,
		available: false
	});
	await expect.element(viaZernio()).not.toBeInTheDocument();
	await expect.element(page.getByRole('dialog', { name: 'Connect Bluesky' })).toBeVisible();
	await expect.element(page.getByLabelText(/App password/i)).toBeVisible();
});

it('rejects unsafe authorization URLs without reflecting provider data', async () => {
	await render(Toaster);
	const { onContinue } = await openNetwork();
	vi.spyOn(client, 'POST').mockResolvedValue({
		data: { auth_url: 'javascript:alert("secret")' },
		response: new Response()
	});
	await viaZernio().click();
	await expect.element(page.getByText(/Couldn’t connect this account/)).toBeVisible();
	expect(document.body.textContent).not.toContain('secret');
	expect(onContinue).not.toHaveBeenCalled();
});

async function renderZernioReturn(query: string) {
	const workspace = await setupWorkspace();
	workspaceCtx.currentWorkspace = workspace;
	route.url = new URL(`https://app.example/accounts?${query}`);
	vi.spyOn(client, 'GET').mockResolvedValue({ data: [], response: new Response() });
	const post = vi.spyOn(client, 'POST').mockRejectedValue(new Error('Unexpected request'));
	const renderPage = () => {
		render(Toaster);
		return render(AccountsPage);
	};
	return { post, workspace, renderPage };
}

it('clears provider data before completing and opens the composer only with server IDs', async () => {
	const { post, workspace, renderPage } = await renderZernioReturn(
		'zernio_state=opaque&connected=true&connectionId=remote&account_id=fake&account_ids=fake&workspace_id=other&username=private#profile'
	);
	const accountURLs: string[] = [];
	post.mockImplementation(async () => {
		accountURLs.push((route.shallow?.url ?? route.url).href);
		return {
			data: { workspace_id: workspace.id, account_ids: ['saved'], open_fresh_composer: true },
			response: new Response()
		};
	});
	renderPage();
	await expect.poll(() => navigate.mock.calls.length).toBe(2);
	expect(accountURLs).toEqual(['https://app.example/accounts']);
	expect(navigate).toHaveBeenNthCalledWith(1, '/accounts', { shallow: true, replace: true });
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/complete',
		expect.objectContaining({ body: { state: 'opaque' } })
	);
	expect(route.url.searchParams.get('workspace_id')).toBe(workspace.id);
	expect(route.url.searchParams.get('account_ids')).toBe('saved');
});

it.each([
	['zernio_state=opaque&error=access_denied&error_description=private', /Connection cancelled/],
	['connected=true&connectionId=private&account_id=fake', /Couldn’t connect this account/],
	['zernio_state=&connected=true&connectionId=private', /Couldn’t connect this account/],
	['zernio_state=opaque&zernio_state=private', /Couldn’t connect this account/]
] as const)(
	'discards failed and ambiguous callbacks without posting %s',
	async (query, message) => {
		const { post, renderPage } = await renderZernioReturn(query);
		renderPage();
		await expect.element(page.getByText(message)).toBeVisible();
		expect(document.body.textContent).not.toContain('private');
		expect((route.shallow?.url ?? route.url).href).toBe('https://app.example/accounts');
		expect(post).not.toHaveBeenCalled();
	}
);

it('retries a pending connection and ignores the callback’s request for a new composer', async () => {
	const { post, workspace, renderPage } = await renderZernioReturn(
		'zernio_state=opaque&open_fresh_composer=true'
	);
	post
		.mockResolvedValueOnce({
			error: { code: 'zernio_pending' },
			response: new Response(null, { status: 409 })
		})
		.mockResolvedValueOnce({
			data: { workspace_id: workspace.id, account_ids: ['saved'], open_fresh_composer: false },
			response: new Response()
		});
	renderPage();
	await expect.element(page.getByText('Account connected.')).toBeVisible();
	expect(post).toHaveBeenCalledTimes(2);
	expect((route.shallow?.url ?? route.url).href).toBe('https://app.example/accounts');
});

it('rechecks the original pending connection without opening another login', async () => {
	const { post, workspace, renderPage } = await renderZernioReturn('zernio_state=opaque');
	post.mockResolvedValue({
		error: { code: 'zernio_pending' },
		response: new Response(null, { status: 409 })
	});
	renderPage();
	const retry = page.getByRole('button', { name: 'Try again' });
	await expect.element(retry, { timeout: 4500 }).toBeVisible();
	post.mockResolvedValueOnce({
		data: { workspace_id: workspace.id, account_ids: ['saved'] },
		response: new Response()
	});
	await retry.click();
	await expect.element(page.getByText('Account connected.')).toBeVisible();
	expect(post).toHaveBeenCalledTimes(4);
	expect(post).toHaveBeenLastCalledWith(
		'/accounts/zernio/complete',
		expect.objectContaining({ body: { state: 'opaque' } })
	);
}, 8000);

it('discards the callback when the signed-in session expires during URL cleanup', async () => {
	const { post, renderPage } = await renderZernioReturn('zernio_state=opaque');
	navigate.mockImplementationOnce(async (href) => {
		auth.expireSession();
		route.url = new URL(href, route.url);
	});
	try {
		await renderPage();
		expect((route.shallow?.url ?? route.url).href).toBe('https://app.example/accounts');
		expect(post).not.toHaveBeenCalled();
	} finally {
		auth.setUser(null);
	}
});

it('does not retry a rejected connection or display provider details', async () => {
	const { post, renderPage } = await renderZernioReturn('zernio_state=opaque&connected=true');
	post.mockResolvedValueOnce({
		error: { code: 'conflict', detail: 'private' },
		response: new Response(null, { status: 409 })
	});
	renderPage();
	await expect.element(page.getByText(/Couldn’t connect this account/)).toBeVisible();
	expect(post).toHaveBeenCalledTimes(1);
	expect(document.body.textContent).not.toContain('private');
});

async function renderZernioAccount(
	instanceAdmin: boolean,
	platform = 'instagram',
	verified = true,
	managed = false,
	role: Workspace['role'] = 'admin',
	scheduledFor: string[] = []
) {
	const workspace = { ...(await setupWorkspace(instanceAdmin)), role };
	const account = {
		id: 'local',
		slug: 'orchard',
		platform,
		account_username: 'orchard',
		publishing_backend: 'zernio',
		zernio_managed: managed,
		capability_checked_at: verified ? '2026-12-10T12:00:00Z' : undefined,
		is_active: true,
		grant_destination_count: 1
	};
	const get = vi.spyOn(client, 'GET').mockImplementation(async (path) => ({
		response: new Response(),
		data:
			path === '/publications'
				? scheduledFor.map((id, index) => ({
						id: `post-${index}`,
						workspace_id: workspace.id,
						status: 'scheduled',
						renditions: [{ id: `rendition-${index}`, social_account_id: id }]
					}))
				: path === '/accounts/zernio'
					? { configured: true, platforms: [platform], enabled_platforms: [platform] }
					: path === '/accounts'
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
										auth_mode: managed ? 'zernio' : 'oauth',
										status: 'available',
										configured: true,
										zernio_configured: instanceAdmin,
										zernio_managed: managed,
										zernio_available: true,
										zernio_manage: instanceAdmin
									}
								]
	}));
	const remove = vi.spyOn(client, 'DELETE').mockResolvedValue({
		response: new Response(null, { status: 204 }),
		data: undefined
	});
	renderAccounts({
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});
	const card = page.getByTestId('account-card-local');
	await expect
		.element(card)
		.toHaveTextContent(
			managed ? 'Instagram' : platform === 'x' ? 'X via Zernio' : 'Instagram via Zernio'
		);
	const actions = card.getByRole('button', { name: /Actions for/ });
	return { get, remove, actions, card };
}

it('lets a workspace admin reconnect or remove a managed account without managing a key', async () => {
	const { card, actions, remove } = await renderZernioAccount(false, 'instagram', false, true);
	expect(card.element().textContent).not.toContain('Zernio');
	await card.getByRole('button', { name: 'Reconnect account' }).click();
	await expect.element(page.getByRole('button', { name: /Continue with Instagram/ })).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await actions.click();
	await page.getByRole('menuitem', { name: 'Disconnect this destination' }).click();
	const confirmation = page.getByRole('dialog', { name: /Disconnect/ });
	await expect.element(confirmation).toBeVisible();
	expect(confirmation.element().textContent).not.toContain('Zernio');
	await confirmation.getByRole('button', { name: 'Disconnect this destination' }).click();
	expect(remove).toHaveBeenCalledWith('/accounts/{account_id}', {
		params: { path: { account_id: 'local' } }
	});
});

it('lets editors renew managed access in account details without removing the account', async () => {
	const { actions } = await renderZernioAccount(false, 'instagram', true, true, 'editor');
	await actions.click();
	await expect
		.element(page.getByRole('menuitem', { name: /Disconnect|Remove/ }))
		.not.toBeInTheDocument();
	await page.getByRole('menuitem', { name: 'Account details' }).click();
	const drawer = page.getByTestId('account-settings-drawer');
	await drawer.getByRole('button', { name: 'Reconnect account' }).click();
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { auth_url: 'https://login.example/sign-in' },
		response: new Response()
	});
	await page.getByRole('button', { name: /Continue with Instagram/ }).click();
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/connect',
		expect.objectContaining({
			body: { platform: 'instagram', workspace_id: 'workspace-google-business' }
		})
	);
});

it('offers Zernio repair on the Accounts page to a workspace admin who manages Zernio', async () => {
	const { card } = await renderZernioAccount(true, 'instagram', false);
	await expect
		.element(card.getByRole('link', { name: 'Reconnect account' }))
		.toHaveAttribute('href', '#zernio-settings');
	await expect.element(page.getByRole('button', { name: 'Manage Zernio' })).toBeVisible();
});

it('tells members who can restore a rejected connection without exposing key actions', async () => {
	const { card } = await renderZernioAccount(false, 'instagram', false);
	await expect.element(card).toHaveTextContent(/Ask a workspace admin to reconnect/);
	await expect
		.element(card.getByRole('link', { name: 'Reconnect account' }))
		.not.toBeInTheDocument();
});

it('lets a workspace admin disconnect a Zernio account when the instance hides key setup', async () => {
	const { actions, remove } = await renderZernioAccount(false);
	await expect
		.element(page.getByRole('button', { name: /Set up Zernio|Manage Zernio/ }))
		.not.toBeInTheDocument();
	await actions.click();
	await page.getByRole('menuitem', { name: 'Disconnect this destination' }).click();
	await page
		.getByRole('dialog', { name: /Disconnect/ })
		.getByRole('button', { name: 'Disconnect this destination' })
		.click();
	expect(remove).toHaveBeenCalledWith('/accounts/{account_id}', {
		params: { path: { account_id: 'local' } }
	});
});

it('says how many scheduled posts an account leaves behind before disconnecting it', async () => {
	const { actions, card } = await renderZernioAccount(false, 'instagram', true, false, 'admin', [
		'local',
		'another-account',
		'local'
	]);
	await expect.element(card).toHaveTextContent(/Analytics off/);
	await actions.click();
	await page.getByRole('menuitem', { name: 'Disconnect this destination' }).click();
	await expect
		.element(page.getByRole('dialog', { name: /Disconnect/ }))
		.toHaveTextContent(/2 scheduled posts include this account/);
});

it('lets a member inspect a Zernio account without disconnecting it', async () => {
	const { actions } = await renderZernioAccount(false, 'instagram', true, false, 'editor');
	await actions.click();
	await expect
		.element(page.getByRole('button', { name: /Set up Zernio|Manage Zernio/ }))
		.not.toBeInTheDocument();
	await expect.element(page.getByRole('menuitem', { name: 'Account details' })).toBeVisible();
	await expect
		.element(page.getByRole('menuitem', { name: /Disconnect|Remove/ }))
		.not.toBeInTheDocument();
});

it('keeps individual Zernio disconnect separate from key removal and native settings', async () => {
	const { get, remove, actions } = await renderZernioAccount(true, 'x');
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

it('connects one Slack channel without reflecting errors containing a bot token', async () => {
	const workspace = await setupWorkspace(true);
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
	renderAccounts({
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
		.getByRole('button', { name: /^Connect / })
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

it.each([
	{
		name: 'tells the person who runs the server what X refused',
		admin: true,
		code: 'provider_app_refused',
		says: /Check the app’s keys and callback address/,
		action: 'Setup guide'
	},
	{
		name: 'tells everyone else who can fix a network',
		admin: false,
		code: 'provider_app_refused',
		says: 'Whoever runs this server can fix this.',
		action: null
	},
	{
		name: 'offers another try when the failure can pass',
		admin: false,
		code: 'bad_request',
		says: /Try again in a moment/,
		action: 'Try again'
	}
])('$name', async ({ admin, code, says, action }) => {
	const workspace = await setupWorkspace(admin);
	const opened = vi.spyOn(window, 'open').mockReturnValue(null);
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [], response };
		if (path === '/accounts/{platform}/auth-url') {
			return {
				error: {
					status: code === 'bad_request' ? 400 : 409,
					code,
					detail: 'X did not start the sign-in. Try again in a moment.'
				},
				response
			};
		}
		if (path !== '/accounts/providers') throw new Error('Unexpected request');
		const network = { auth_mode: 'oauth', status: 'available', configured: true };
		return {
			data: [
				{
					...network,
					platform: 'x',
					display_name: 'X (Twitter)',
					readiness: { state: 'healthy', connectable: true }
				},
				{
					...network,
					platform: 'instagram',
					display_name: 'Instagram',
					configured: false,
					readiness: { state: 'needs_configuration', connectable: false }
				}
			],
			response
		};
	});
	render(Toaster);
	renderAccounts({
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn(),
		connectOnly: true
	});

	const unavailable = page.getByTestId('unavailable-networks');
	await expect.element(unavailable.getByRole('listitem')).toHaveTextContent('Instagram');
	expect(unavailable.getByRole('button').query()).toBeNull();

	await page.getByRole('button', { name: 'Connect X (Twitter)' }).click();
	await expect.element(page.getByText(says)).toBeVisible();
	if (action !== 'Try again')
		await expect.element(page.getByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
	if (!action) {
		await expect.element(page.getByRole('button', { name: 'Setup guide' })).not.toBeInTheDocument();
		return;
	}
	await expect.element(page.getByRole('button', { name: action })).toBeVisible();
	if (action === 'Try again') return;
	await page.getByRole('button', { name: action }).click();
	expect(opened).toHaveBeenCalledWith(
		'https://openpo.st/docs/self-hosting/integrations/x',
		'_blank',
		expect.any(String)
	);
});

it('buffers external post comments until Save details, discards on Cancel, and updates caches cleanly', async () => {
	const workspace = await setupWorkspace(true);
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	let storedEnabled = false;
	const batchKey = externalCommentSettingsQueryKeys.accountSettings(workspace.id, [
		account.id,
		'acc-other'
	]);
	const singleKey = externalCommentSettingsQueryKeys.accountSettings(workspace.id, [account.id]);
	queryClient.setQueryData(batchKey, []);

	const get = vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/accounts/zernio') {
			return {
				data: { configured: true, platforms: ['instagram'], enabled_platforms: ['instagram'] },
				response
			};
		}
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: true,
						effective_enabled: true
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: storedEnabled,
							enabled: storedEnabled,
							effective_enabled: storedEnabled
						}
					]
				},
				response
			};
		}
		return {
			data: [
				{
					platform: 'instagram',
					display_name: 'Instagram',
					auth_mode: 'oauth',
					status: 'available',
					configured: true,
					zernio_configured: true,
					zernio_available: true,
					zernio_manage: true
				}
			],
			response
		};
	});
	const patch = vi.spyOn(client, 'PATCH').mockResolvedValue({
		data: account,
		response: new Response()
	});
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		data: [],
		response: new Response()
	});
	const put = vi.spyOn(client, 'PUT').mockImplementation(async () => {
		storedEnabled = true;
		return {
			data: {
				setting: {
					social_account_id: account.id,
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

	render(Toaster);
	renderAccounts({
		workspace,
		workspaces: [workspace],
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const card = page.getByTestId('account-card-acc-ig');
	await expect.element(card).toBeVisible();
	await card.getByRole('button', { name: /Actions for/ }).click();
	await page.getByRole('menuitem', { name: 'Account details' }).click();

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'false');
	expect(get).toHaveBeenCalledWith(
		'/external-comment-settings',
		expect.objectContaining({
			params: { query: { workspace_id: workspace.id, account_ids: account.id } }
		})
	);

	// Toggling buffers the change without firing PUT immediately; Cancel discards it.
	await externalSwitch.click();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');
	expect(put).not.toHaveBeenCalled();

	await drawer.getByRole('button', { name: 'Cancel' }).click();
	await expect.element(drawer).not.toBeInTheDocument();
	expect(patch).not.toHaveBeenCalled();
	expect(post).not.toHaveBeenCalled();
	expect(put).not.toHaveBeenCalled();

	// Reopening shows the original stored state; saving persists and updates caches in order.
	await card.getByRole('button', { name: /Actions for/ }).click();
	await page.getByRole('menuitem', { name: 'Account details' }).click();
	await expect.element(drawer).toBeVisible();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'false');

	await externalSwitch.click();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');
	await drawer.getByRole('button', { name: 'Save details' }).click();
	await expect.element(drawer).not.toBeInTheDocument();

	expect(put).toHaveBeenCalledWith('/accounts/{account_id}/external-comments', {
		params: { path: { account_id: account.id } },
		body: { enabled: true }
	});
	expect(queryClient.getQueryState(batchKey)?.isInvalidated).toBe(true);
	expect(queryClient.getQueryState(singleKey)?.isInvalidated).toBe(false);
	expect(queryClient.getQueryData(singleKey)).toEqual([
		expect.objectContaining({ social_account_id: account.id, enabled: true, stored_exists: true })
	]);
});

it('persists engagement before external post comments when enabling both together', async () => {
	const workspace = await setupWorkspace(true);
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	const callOrder: string[] = [];
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: false,
						effective_enabled: false
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: false,
							enabled: false,
							effective_enabled: false
						}
					]
				},
				response
			};
		}
		return { data: [], response };
	});
	vi.spyOn(client, 'PATCH').mockImplementation(async () => {
		callOrder.push('PATCH /accounts');
		return { data: account, response: new Response() };
	});
	vi.spyOn(client, 'POST').mockImplementation(async () => {
		callOrder.push('POST /account-features');
		return { data: [], response: new Response() };
	});
	vi.spyOn(client, 'PUT').mockImplementation(async () => {
		callOrder.push('PUT /external-comments');
		return {
			data: {
				setting: {
					social_account_id: account.id,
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

	renderAccounts({
		workspace,
		workspaces: [workspace],
		accountId: account.id,
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	const engagementSwitch = drawer.getByRole('switch', { name: /Inbox activity/ });
	await expect.element(engagementSwitch).toHaveAttribute('aria-checked', 'false');
	await expect
		.element(drawer.getByTestId(`feature-${account.id}-external-comments`))
		.not.toBeInTheDocument();

	await engagementSwitch.click();
	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'false');
	await externalSwitch.click();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');

	await drawer.getByRole('button', { name: 'Save details' }).click();
	await expect.element(drawer).not.toBeInTheDocument();
	expect(callOrder).toEqual([
		'PATCH /accounts',
		'POST /account-features',
		'PUT /external-comments'
	]);
});

it('keeps the drawer open with an error toast when saving external comments fails and allows retry', async () => {
	const workspace = await setupWorkspace(true);
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: true,
						effective_enabled: true
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: false,
							enabled: false,
							effective_enabled: false
						}
					]
				},
				response
			};
		}
		return { data: [], response };
	});
	vi.spyOn(client, 'PATCH').mockResolvedValue({ data: account, response: new Response() });
	vi.spyOn(client, 'POST').mockResolvedValue({ data: [], response: new Response() });
	const put = vi
		.spyOn(client, 'PUT')
		.mockResolvedValueOnce({
			error: { status: 500, detail: 'failed to save external comment setting' },
			response: new Response(null, { status: 500 })
		})
		.mockResolvedValueOnce({
			data: {
				setting: {
					social_account_id: account.id,
					supported: true,
					default_enabled_for_new: true,
					stored_exists: true,
					enabled: true,
					effective_enabled: true
				}
			},
			response: new Response()
		});

	render(Toaster);
	renderAccounts({
		workspace,
		workspaces: [workspace],
		accountId: account.id,
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await externalSwitch.click();
	await drawer.getByRole('button', { name: 'Save details' }).click();

	await expect.element(page.getByText(/Could not update external post comments\./)).toBeVisible();
	expect(document.body.textContent).not.toContain(
		'Could not update external post comments. Try again.'
	);
	await expect.element(drawer).toBeVisible();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');

	await drawer.getByRole('button', { name: 'Save details' }).click();
	await expect.element(drawer).not.toBeInTheDocument();
	expect(put).toHaveBeenCalledTimes(2);
});

it('ignores a stale background external comment settings GET after the user toggles the switch', async () => {
	const workspace = await setupWorkspace(true);
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	const singleKey = externalCommentSettingsQueryKeys.accountSettings(workspace.id, [account.id]);
	queryClient.setQueryData(
		singleKey,
		[
			{
				social_account_id: account.id,
				supported: true,
				default_enabled_for_new: true,
				stored_exists: false,
				enabled: false,
				effective_enabled: false
			}
		],
		{ updatedAt: 1 }
	);
	type DeferredResolver = { resolve?: () => void };
	const deferredExternalGet: DeferredResolver = {};
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: true,
						effective_enabled: true
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			await new Promise<void>((resolve) => {
				deferredExternalGet.resolve = resolve;
			});
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: false,
							enabled: false,
							effective_enabled: false
						}
					]
				},
				response
			};
		}
		return { data: [], response };
	});

	renderAccounts({
		workspace,
		workspaces: [workspace],
		accountId: account.id,
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'false');
	await expect.poll(() => deferredExternalGet.resolve !== undefined).toBe(true);

	await externalSwitch.click();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');

	deferredExternalGet.resolve?.();
	await Promise.resolve();
	await Promise.resolve();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');
});

it('shows a non-blocking retry notice when external comment settings fail to load', async () => {
	const workspace = await setupWorkspace(true);
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	let failExternal = true;
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: true,
						effective_enabled: true
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			if (failExternal) {
				return {
					error: { status: 500, detail: 'failed to load external comments' },
					response: new Response(null, { status: 500 })
				};
			}
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: true,
							enabled: true,
							effective_enabled: true
						}
					]
				},
				response
			};
		}
		return { data: [], response };
	});

	renderAccounts({
		workspace,
		workspaces: [workspace],
		accountId: account.id,
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	await expect.element(drawer.getByRole('switch', { name: /Inbox activity/ })).toBeVisible();
	await expect.element(drawer.getByText(/Could not load external post comments\./)).toBeVisible();

	failExternal = false;
	await drawer.getByRole('button', { name: 'Try again' }).click();

	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await expect.element(externalSwitch).toBeVisible();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');
	await expect
		.element(drawer.getByText(/Could not load external post comments\./))
		.not.toBeInTheDocument();
});

it('disables the external comments switch in account details for read-only workspace members', async () => {
	const workspace = { ...(await setupWorkspace(false)), role: 'viewer' as const, can_edit: false };
	const account = {
		id: 'acc-ig',
		slug: 'studio-ig',
		platform: 'instagram',
		account_username: 'studio',
		publishing_backend: 'zernio',
		capability_checked_at: '2026-12-10T12:00:00Z',
		is_active: true,
		grant_destination_count: 1
	};
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const response = new Response();
		if (path === '/accounts') return { data: [account], response };
		if (path === '/account-features') {
			return {
				data: [
					{
						workspace_id: workspace.id,
						social_account_id: account.id,
						platform: 'instagram',
						feature: 'engagement',
						supported: true,
						availability: 'available',
						reason_code: 'available',
						stored_exists: true,
						stored_enabled: true,
						effective_enabled: true
					}
				],
				response
			};
		}
		if (path === '/external-comment-settings') {
			return {
				data: {
					settings: [
						{
							social_account_id: account.id,
							supported: true,
							default_enabled_for_new: true,
							stored_exists: true,
							enabled: true,
							effective_enabled: true
						}
					]
				},
				response
			};
		}
		return { data: [], response };
	});
	const put = vi.spyOn(client, 'PUT');

	renderAccounts({
		workspace,
		workspaces: [workspace],
		accountId: account.id,
		links,
		onContinue: vi.fn(),
		onAccountsChanged: vi.fn()
	});

	const drawer = page.getByTestId('account-settings-drawer');
	await expect.element(drawer).toBeVisible();
	const externalSwitch = drawer.getByRole('switch', {
		name: /Include comments on posts outside OpenPost/
	});
	await expect.element(externalSwitch).toBeDisabled();
	await expect.element(externalSwitch).toHaveAttribute('aria-checked', 'true');
	expect(put).not.toHaveBeenCalled();
});
