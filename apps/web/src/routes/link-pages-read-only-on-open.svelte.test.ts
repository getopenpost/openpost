/**
 * Guard against state changes on page load across every route in `src/routes`.
 *
 * Opening a link proves nothing about who sent it. Every `+page.svelte` route
 * in this directory must appear in exactly one of two places below:
 * 1. `MOUNTED_ROUTES`: loaded (including any `+page.ts` `load`) and mounted
 *    under fake timers advanced 60 seconds, asserting the exact API calls made.
 * 2. `EXEMPT_ROUTE_GROUPS`: explicitly exempt with a plain, truthful reason.
 *
 * Notes on OAuth callbacks:
 * - `/accounts/callback` is tied to the signed-in user, not to the browser tab;
 *   it auto-completes when the provider returned a single account.
 * - `/accounts` finishes a Zernio connection tied to the signed-in person and
 *   their session.
 * - `/oauth/x-messaging` finishes an X messaging callback bound to the browser
 *   tab's `sessionStorage` state.
 */
import { page } from '$app/state';
import type { SocialAccount } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { queryClient } from '#lib/query/client.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';

// No router runs here, so a page cannot give itself another address.
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock(import('#lib/back-to-close.svelte.ts'), async (original) => ({
	...(await original()),
	replaceAddress: async () => {}
}));

type PageModule = { default: Component };
type LoadResult = void | Record<string, string | number | boolean | null | undefined>;
type LoadModule = {
	load?: (event: {
		url: URL;
		params: Record<string, string>;
		fetch: typeof fetch;
	}) => LoadResult | Promise<LoadResult>;
};

const ALL_PAGE_MODULES = import.meta.glob<PageModule>(['./+page.svelte', './**/+page.svelte']);
const ALL_LOAD_MODULES = import.meta.glob<LoadModule>(['./+page.ts', './**/+page.ts']);

const MOUNTED_ROUTES = [
	'./cli/authorize/+page.svelte',
	'./invite/+page.svelte',
	'./ownership-transfer/+page.svelte',
	'./oauth/authorize/+page.svelte',
	'./connect/+page.svelte',
	'./approve/+page.svelte',
	'./draft-import/+page.svelte',
	'./reset-password/+page.svelte',
	'./verify-email/+page.svelte',
	'./workflows/copies/+page.svelte'
] as const;

type MountedRoute = (typeof MOUNTED_ROUTES)[number];

interface ExemptRouteGroup {
	reason: string;
	routes: readonly string[];
}

const EXEMPT_ROUTE_GROUPS: readonly ExemptRouteGroup[] = [
	{
		reason:
			'finishes a network OAuth selection tied to the signed-in user (not the browser tab); auto-completes when only one account was returned',
		routes: ['./accounts/callback/+page.svelte']
	},
	{
		reason: 'finishes a Zernio connection that is tied to the signed-in person and their session',
		routes: ['./accounts/+page.svelte']
	},
	{
		reason:
			'OAuth callback bound to browser storage; waits for form submit or consumes tab-scoped sessionStorage state',
		routes: [
			'./accounts/mastodon/callback/+page.svelte',
			'./accounts/pixelfed/callback/+page.svelte',
			'./oauth/x-messaging/+page.svelte'
		]
	},
	{
		reason:
			'consumes a single-use support impersonation code in a signed-out private window and refuses signed-in sessions',
		routes: ['./impersonate/+page.svelte']
	},
	{
		reason:
			'creates a design when opened with ?preset=, ?template=, or ?source_media= (intentional creation entry point)',
		routes: ['./image-editor/new/+page.svelte']
	},
	{
		reason:
			'creates a video project on open, or converts a legacy Quick Cut project once when ?project= is set',
		routes: ['./video-editor/new/+page.svelte', './quick-cut/+page.svelte']
	},
	{
		reason:
			'makes the server read the public page named in ?site= for onboarding preview, and saves nothing until confirmed',
		routes: ['./onboarding/website/+page.svelte']
	},
	{
		reason:
			'creates or loads a Paddle checkout session for the signed-in organization; payment still requires submitting the form',
		routes: ['./checkout/+page.svelte']
	},
	{
		reason: 'opens stored work; a link only chooses what is shown',
		routes: [
			'./+page.svelte',
			'./analytics/+page.svelte',
			'./analytics/links/+page.svelte',
			'./analytics/links/[id]/+page.svelte',
			'./analytics/links/clicks/+page.svelte',
			'./analytics/week/+page.svelte',
			'./calendar/+page.svelte',
			'./grow/+page.svelte',
			'./ideas/+page.svelte',
			'./image-editor/+page.svelte',
			'./image-editor/[id]/+page.svelte',
			'./inbox/engagement/+page.svelte',
			'./inbox/messages/+page.svelte',
			'./inbox/notifications/+page.svelte',
			'./inbox/regulars/+page.svelte',
			'./media/+page.svelte',
			'./prompts/+page.svelte',
			'./publications/+page.svelte',
			'./publications/[id]/+page.svelte',
			'./record/+page.svelte',
			'./review/+page.svelte',
			'./search/+page.svelte',
			'./settings/+page.svelte',
			'./studio/+page.svelte',
			'./templates/+page.svelte',
			'./templates/[id]/+page.svelte',
			'./today/+page.svelte',
			'./video-editor/+page.svelte',
			'./video-editor/[id]/+page.svelte',
			'./voice-profiles/+page.svelte',
			'./workflows/+page.svelte',
			'./workflows/[id]/+page.svelte',
			'./workflows/connections/+page.svelte',
			'./workflows/reposts/+page.svelte'
		]
	},
	{
		reason: 'auth entry, onboarding form, or read-only public/preview page with no write on open',
		routes: [
			'./account-deleted/+page.svelte',
			'./forgot-password/+page.svelte',
			'./legal-acceptance/+page.svelte',
			'./login/+page.svelte',
			'./onboarding/+page.svelte',
			'./preview/+page.svelte',
			'./register/+page.svelte',
			'./u/[username]/+page.svelte'
		]
	},
	{
		reason: 'redirect-only route handled in +page.ts; no page body or network calls',
		routes: ['./themes/[...theme]/+page.svelte']
	}
];

const signedInUser = {
	...userProfileDefaults,
	id: 'user-1',
	email: 'person@example.com',
	username: 'person',
	public_profile_enabled: false,
	is_admin: false,
	is_managed: false,
	has_password: true,
	legal_acceptance_required: false,
	email_verified: true,
	created_at: '2026-09-02T12:00:00Z'
};

const adminWorkspace: Workspace = {
	id: 'workspace-1',
	name: 'Launch',
	organization_id: 'org-1',
	organization_name: 'Launch Org',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	created_at: '2026-09-02T12:00:00Z',
	avatar_url: '',
	color: '',
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};

type RecordedCall = { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string };
type RecordedFetch = { method: string; url: string };

function createRecorder(accounts: readonly SocialAccount[] = []) {
	const calls: RecordedCall[] = [];
	const fetchCalls: RecordedFetch[] = [];

	vi.spyOn(client, 'GET').mockImplementation(async (path: string) => {
		calls.push({ method: 'GET', path });
		if (path === '/cli/auth/session') {
			return {
				data: {
					client_name: 'OpenPost Mobile',
					client_os: 'ios',
					client_version: '1.0.0',
					requested_scopes: 'cli:full',
					expires_at: '2027-01-01T00:00:00Z'
				},
				response: new Response()
			};
		}
		if (
			path === '/workspace-invitations/preview' ||
			path === '/workspace-invitations/{id}/preview'
		) {
			return {
				data: {
					workspace_name: 'Launch',
					inviter_name: 'Rodrigo',
					email: signedInUser.email,
					role: 'editor',
					status: 'pending'
				},
				response: new Response()
			};
		}
		if (path === '/organization-ownership-transfers/resolve') {
			return {
				data: {
					organization_id: 'org-1',
					organization_name: 'Launch Org',
					prior_owner_email: 'owner@example.com',
					expires_at: '2027-01-01T00:00:00Z'
				},
				response: new Response()
			};
		}
		if (path === '/external-applications/oauth/request') {
			return {
				data: {
					application: { id: 'app-1', name: 'Partner Tool' }
				},
				response: new Response()
			};
		}
		if (path === '/accounts') {
			return { data: accounts, response: new Response() };
		}
		if (path === '/crosspost-rules') {
			return {
				data: {
					rules: [],
					origins: accounts.map(({ id }) => ({ account_id: id, available: true, metered: false }))
				},
				response: new Response()
			};
		}
		if (path === '/crosspost-items') {
			return { data: { items: [] }, response: new Response() };
		}
		return {
			data: undefined,
			error: { detail: 'not mocked' },
			response: new Response(null, { status: 404 })
		};
	});

	vi.spyOn(client, 'POST').mockImplementation(async (path: string) => {
		calls.push({ method: 'POST', path });
		if (path === '/connection-links/preview') {
			return {
				data: {
					workspace_name: 'Launch',
					platforms: ['bluesky'],
					expires_at: '2027-01-01T00:00:00Z'
				},
				response: new Response()
			};
		}
		if (path === '/connection-links/review') {
			return {
				data: {
					workspace_name: 'Launch',
					platform: 'bluesky',
					accounts: ['@launch.bsky.social'],
					confirmation: 'confirm-token'
				},
				response: new Response()
			};
		}
		if (path === '/review-links/open') {
			return {
				data: {
					status: 'open',
					workspace: { name: 'Launch', avatar_url: '' },
					items: [
						{
							post_id: 'post-1',
							review_id: 'review-1',
							epoch: 1,
							state: 'pending',
							post: {
								id: 'post-1',
								scheduled_at: '2027-01-01T12:00:00Z',
								renditions: []
							}
						}
					]
				},
				response: new Response()
			};
		}
		return { data: {}, response: new Response() };
	});

	for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
		vi.spyOn(client, method).mockImplementation(async (path: string) => {
			calls.push({ method, path });
			return { data: {}, response: new Response() };
		});
	}

	const realFetch = globalThis.fetch.bind(globalThis);
	vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		const method = (
			init?.method ?? (input instanceof Request ? input.method : 'GET')
		).toUpperCase();
		if (url.includes('/api/')) {
			fetchCalls.push({ method, url });
			return Promise.resolve(new Response('{}', { status: 200 }));
		}
		return realFetch(input, init);
	});

	return {
		allCalls: () => [...calls],
		fetchCalls: () => [...fetchCalls],
		clear: () => {
			calls.length = 0;
			fetchCalls.length = 0;
		}
	};
}

async function openRoute(route: MountedRoute, url: URL, params: Record<string, string> = {}) {
	vi.spyOn(page, 'url', 'get').mockReturnValue(url);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
	const loadKey = route.replace(/\+page\.svelte$/, '+page.ts');
	const loadModule = ALL_LOAD_MODULES[loadKey];
	if (loadModule) {
		const loaded = await loadModule();
		if (loaded.load) {
			await loaded.load({ url, params, fetch: globalThis.fetch });
		}
	}
	const pageModule = await ALL_PAGE_MODULES[route]();
	const screen = await render(
		pageModule.default,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await vi.advanceTimersByTimeAsync(0);
	await vi.advanceTimersByTimeAsync(60_000);
	vi.useRealTimers();
	return screen;
}

describe('route inventory coverage', () => {
	it('classifies every +page.svelte route in src/routes exactly once with no stale entries', () => {
		const discovered = Object.keys(ALL_PAGE_MODULES).sort();
		const discoveredSet = new Set(discovered);
		const seen = new Map<string, string>();
		const duplicates: string[] = [];

		for (const route of MOUNTED_ROUTES) {
			if (seen.has(route)) duplicates.push(route);
			seen.set(route, 'mounted');
		}
		for (const group of EXEMPT_ROUTE_GROUPS) {
			expect(group.reason.trim().length).toBeGreaterThan(0);
			for (const route of group.routes) {
				if (seen.has(route)) duplicates.push(route);
				seen.set(route, group.reason);
			}
		}

		const unclassified = discovered.filter((route) => !seen.has(route));
		const stale = [...seen.keys()].filter((route) => !discoveredSet.has(route)).sort();

		expect(duplicates).toEqual([]);
		expect(unclassified).toEqual([]);
		expect(stale).toEqual([]);
	});
});

describe('link-reached pages stay read-only until a click', () => {
	let recorder: ReturnType<typeof createRecorder>;
	const originalPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
	const savedCurrentWorkspace = workspaceCtx.currentWorkspace;
	const savedWorkspaces = workspaceCtx.workspaces;

	beforeEach(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		queryClient.clear();
		sessionStorage.clear();
		delete window.openPostConnection;
		delete window.openPostReviewLink;
		auth.clearLocal();
		await auth.setUser(signedInUser);
		workspaceCtx.currentWorkspace = adminWorkspace;
		workspaceCtx.workspaces = [adminWorkspace];
		recorder = createRecorder();
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
		auth.clearLocal();
		workspaceCtx.currentWorkspace = savedCurrentWorkspace;
		workspaceCtx.workspaces = savedWorkspaces;
		sessionStorage.clear();
		delete window.openPostConnection;
		delete window.openPostReviewLink;
		window.history.replaceState(window.history.state, '', originalPath);
		vi.restoreAllMocks();
	});

	it('device pairing (/cli/authorize) only reads session details when a code is linked and reads nothing without one', async () => {
		const withCode = await openRoute(
			'./cli/authorize/+page.svelte',
			new URL('http://localhost/cli/authorize?user_code=WXYZ-2345')
		);
		expect(recorder.allCalls()).toEqual([{ method: 'GET', path: '/cli/auth/session' }]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(withCode.getByTestId('cli-authorize-code')).toHaveTextContent('WXYZ-2345');
		withCode.unmount();

		recorder.clear();
		const withoutCode = await openRoute(
			'./cli/authorize/+page.svelte',
			new URL('http://localhost/cli/authorize')
		);
		expect(recorder.allCalls()).toEqual([]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(withoutCode.getByLabelText('Device code')).toBeVisible();
	});

	it('workspace invitation (/invite) only previews by token or ID without joining', async () => {
		const byToken = await openRoute(
			'./invite/+page.svelte',
			new URL('http://localhost/invite?token=confirm-token-0001')
		);
		expect(recorder.allCalls()).toEqual([
			{ method: 'GET', path: '/workspace-invitations/preview' }
		]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(byToken.getByRole('button', { name: 'Join workspace' })).toBeVisible();
		byToken.unmount();

		recorder.clear();
		const byID = await openRoute(
			'./invite/+page.svelte',
			new URL('http://localhost/invite?id=invite-id-1')
		);
		expect(recorder.allCalls()).toEqual([
			{ method: 'GET', path: '/workspace-invitations/{id}/preview' }
		]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(byID.getByRole('button', { name: 'Join workspace' })).toBeVisible();
	});

	it('ownership transfer (/ownership-transfer) only resolves transfer details', async () => {
		const screen = await openRoute(
			'./ownership-transfer/+page.svelte',
			new URL('http://localhost/ownership-transfer?id=transfer-1')
		);
		expect(recorder.allCalls()).toEqual([
			{ method: 'GET', path: '/organization-ownership-transfers/resolve' }
		]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(screen.getByRole('button', { name: 'Accept ownership' })).toBeVisible();
	});

	it('OAuth authorization (/oauth/authorize) only loads external app details and accounts', async () => {
		const url = new URL('http://localhost/oauth/authorize');
		url.search = new URLSearchParams({
			response_type: 'code',
			client_id: 'op_app_partner',
			redirect_uri: 'https://partner.example/callback',
			scope: 'publications:read',
			state: 'state-1',
			code_challenge: 'challenge-1',
			code_challenge_method: 'S256'
		}).toString();
		const screen = await openRoute('./oauth/authorize/+page.svelte', url);
		expect(recorder.allCalls()).toEqual([
			{ method: 'GET', path: '/external-applications/oauth/request' },
			{ method: 'GET', path: '/accounts' }
		]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(screen.getByText('Partner Tool', { exact: true })).toBeVisible();
	});

	it('client connection (/connect) only sends secret-in-body preview or review reads', async () => {
		window.openPostConnection = { token: 'a'.repeat(64) };
		const previewScreen = await openRoute(
			'./connect/+page.svelte',
			new URL('http://localhost/connect')
		);
		expect(recorder.allCalls()).toEqual([{ method: 'POST', path: '/connection-links/preview' }]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(previewScreen.getByRole('button', { name: 'Bluesky' })).toBeVisible();
		previewScreen.unmount();

		recorder.clear();
		sessionStorage.setItem('openpost:client-connection', 'browser-1');
		window.openPostConnection = { state: '00000000-0000-4000-8000-000000000001' };
		const reviewScreen = await openRoute(
			'./connect/+page.svelte',
			new URL('http://localhost/connect')
		);
		expect(recorder.allCalls()).toEqual([{ method: 'POST', path: '/connection-links/review' }]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(reviewScreen.getByText('@launch.bsky.social')).toBeVisible();
	});

	it('review links (/approve) only open posts for reading without recording a decision', async () => {
		window.openPostReviewLink = 'b'.repeat(64);
		const screen = await openRoute('./approve/+page.svelte', new URL('http://localhost/approve'));
		expect(recorder.allCalls()).toEqual([{ method: 'POST', path: '/review-links/open' }]);
		expect(recorder.fetchCalls()).toEqual([]);
		await expect.element(screen.getByRole('heading', { name: /Launch/ })).toBeVisible();
	});

	it('draft import (/draft-import) makes no API call while opening', async () => {
		await openRoute(
			'./draft-import/+page.svelte',
			new URL('http://localhost/draft-import?token=00000000-0000-4000-8000-000000000002')
		);
		expect(recorder.allCalls()).toEqual([]);
		expect(recorder.fetchCalls()).toEqual([]);
	});

	it('password reset (/reset-password) makes no API call while opening', async () => {
		window.history.replaceState(window.history.state, '', '/reset-password#token=reset-token-1');
		await openRoute(
			'./reset-password/+page.svelte',
			new URL('http://localhost/reset-password#token=reset-token-1')
		);
		expect(recorder.allCalls()).toEqual([]);
		expect(recorder.fetchCalls()).toEqual([]);
	});

	it('email verification (/verify-email) makes no API call while opening', async () => {
		await openRoute(
			'./verify-email/+page.svelte',
			new URL('http://localhost/verify-email?challenge=ch-1&email=person@example.com')
		);
		expect(recorder.allCalls()).toEqual([]);
		expect(recorder.fetchCalls()).toEqual([]);
	});

	it('copying new posts (/workflows/copies) fills in the linked account without saving', async () => {
		recorder = createRecorder(
			['bluesky', 'mastodon'].map((platform) => ({
				id: platform,
				slug: platform,
				platform,
				account_id: platform,
				account_username: `launch-${platform}`,
				account_avatar_url: '',
				instance_url: '',
				is_active: true,
				thread_replies_supported: true,
				messaging_supported: false,
				messages_enabled: false,
				grant_destination_count: 1,
				shared_grant: false
			}))
		);
		const screen = await openRoute(
			'./workflows/copies/+page.svelte',
			new URL('http://localhost/workflows/copies?from=bluesky')
		);
		await expect
			.element(screen.getByRole('dialog').getByLabelText('From'))
			.toHaveTextContent('launch-bluesky');
		const calls = recorder.allCalls();
		expect(new Set(calls.map(({ path }) => path))).toEqual(
			new Set(['/accounts', '/crosspost-rules', '/crosspost-items'])
		);
		expect(calls.filter(({ method }) => method !== 'GET')).toEqual([]);
		expect(recorder.fetchCalls()).toEqual([]);
	});
});
