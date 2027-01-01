/**
 * Guard against state changes on page load for routes reached by link.
 *
 * Opening a link proves nothing about who sent it. Each route mounted here may
 * read and render details, and must wait for an explicit click before mutating
 * server state.
 *
 * Routes intentionally omitted:
 * - `/accounts/callback` and `/oauth/x-messaging`: OAuth return endpoints that
 *   finish a provider redirect started from the signed-in browser tab.
 * - `/impersonate`: consumes a single-use support code in a signed-out private
 *   window and refuses already-signed-in sessions.
 */
import { page } from '$app/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { QueryClient } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { queryClient } from '#lib/query/client.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import CLIAuthorizePage from './cli/authorize/cli-authorize-page.svelte';
import InvitePage from './invite/invite-page.svelte';
import OwnershipTransferPage from './ownership-transfer/+page.svelte';
import OAuthAuthorizePage from './oauth/authorize/oauth-authorize-page.svelte';
import ConnectPage from './connect/+page.svelte';
import ApprovePage from './approve/+page.svelte';
import DraftImportPage from './draft-import/+page.svelte';
import ResetPasswordPage from './reset-password/+page.svelte';
import VerifyEmailPage from './verify-email/+page.svelte';

// These routes accept a bearer token or callback state in a POST body solely
// so secrets stay out of URLs and logs; their handlers perform reads only.
const READ_ONLY_SECRET_IN_BODY_POSTS = new Set([
	'/connection-links/preview',
	'/connection-links/review',
	'/review-links/open'
]);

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

function createRecorder() {
	const calls: RecordedCall[] = [];

	const getMock = vi.spyOn(client, 'GET').mockImplementation(async (path: string) => {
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
			return { data: [], response: new Response() };
		}
		return {
			data: undefined,
			error: { detail: 'not mocked' },
			response: new Response(null, { status: 404 })
		};
	});

	const postMock = vi.spyOn(client, 'POST').mockImplementation(async (path: string) => {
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

	const recordWrite = (method: 'PUT' | 'PATCH' | 'DELETE') =>
		vi.spyOn(client, method).mockImplementation(async (path: string) => {
			calls.push({ method, path });
			return { data: {}, response: new Response() };
		});
	recordWrite('PUT');
	recordWrite('PATCH');
	recordWrite('DELETE');

	const fetchCalls: Array<{ method: string; url: string }> = [];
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

	function unexpectedMutations() {
		const clientMutations = calls.filter(
			(call) =>
				call.method !== 'GET' &&
				!(call.method === 'POST' && READ_ONLY_SECRET_IN_BODY_POSTS.has(call.path))
		);
		const rawFetchMutations = fetchCalls.filter(
			(call) => call.method !== 'GET' && call.method !== 'HEAD'
		);
		return [...clientMutations, ...rawFetchMutations];
	}

	return { calls, getMock, postMock, unexpectedMutations };
}

async function settle() {
	await new Promise((resolve) => setTimeout(resolve, 25));
}

describe('link-reached pages stay read-only until a click', () => {
	let recorder: ReturnType<typeof createRecorder>;
	const originalPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;

	beforeEach(() => {
		vi.restoreAllMocks();
		queryClient.clear();
		sessionStorage.clear();
		delete window.openPostConnection;
		delete window.openPostReviewLink;
		auth.clearLocal();
		auth.setUser(signedInUser);
		recorder = createRecorder();
	});

	afterEach(() => {
		cleanup();
		auth.clearLocal();
		sessionStorage.clear();
		delete window.openPostConnection;
		delete window.openPostReviewLink;
		window.history.replaceState(window.history.state, '', originalPath);
		vi.restoreAllMocks();
	});

	it('device pairing (/cli/authorize) reads session details without approving or denying', async () => {
		const screen = await render(CLIAuthorizePage, {
			dependencies: {
				page: { url: new URL('http://localhost/cli/authorize?user_code=WXYZ-2345') },
				auth,
				workspace: { currentWorkspace: adminWorkspace, workspaces: [adminWorkspace] },
				get: client.GET,
				post: client.POST,
				navigate: vi.fn()
			}
		});
		await expect.element(screen.getByTestId('cli-authorize-code')).toHaveTextContent('WXYZ-2345');
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('workspace invitation by token (/invite?token=) previews without joining', async () => {
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?token=confirm-token-0001') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get: client.GET,
				post: client.POST,
				navigate: vi.fn(),
				cache: queryClient
			}
		});
		await expect.element(screen.getByRole('button', { name: 'Join workspace' })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('workspace invitation by ID (/invite?id=) previews without joining', async () => {
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?id=invite-id-1') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get: client.GET,
				post: client.POST,
				navigate: vi.fn(),
				cache: queryClient
			}
		});
		await expect.element(screen.getByRole('button', { name: 'Join workspace' })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('ownership transfer (/ownership-transfer) resolves details without accepting or declining', async () => {
		vi.spyOn(page, 'url', 'get').mockReturnValue(
			new URL('http://localhost/ownership-transfer?id=transfer-1')
		);
		const screen = await render(OwnershipTransferPage);
		await expect.element(screen.getByRole('button', { name: 'Accept ownership' })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('OAuth authorization (/oauth/authorize) loads app consent without granting access', async () => {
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
		const screen = await render(OAuthAuthorizePage, {
			dependencies: {
				page: { url },
				auth,
				workspace: { currentWorkspace: adminWorkspace, workspaces: [adminWorkspace] },
				get: client.GET,
				post: client.POST,
				cache: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
				navigate: vi.fn()
			}
		});
		await expect.element(screen.getByText('Partner Tool', { exact: true })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('client connection (/connect) previews and reviews without starting or confirming', async () => {
		window.openPostConnection = { token: 'a'.repeat(64) };
		const previewScreen = await render(ConnectPage);
		await expect.element(previewScreen.getByRole('button', { name: 'Bluesky' })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
		previewScreen.unmount();

		sessionStorage.setItem('openpost:client-connection', 'browser-1');
		window.openPostConnection = { state: '00000000-0000-4000-8000-000000000001' };
		const reviewScreen = await render(ConnectPage);
		await expect.element(reviewScreen.getByText('@launch.bsky.social')).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('review links (/approve) open posts for review without recording a decision', async () => {
		window.openPostReviewLink = 'b'.repeat(64);
		const screen = await render(ApprovePage);
		await expect.element(screen.getByRole('heading', { name: /Launch/ })).toBeVisible();
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('draft import (/draft-import) makes no server write while opening', async () => {
		vi.spyOn(page, 'url', 'get').mockReturnValue(
			new URL('http://localhost/draft-import?token=00000000-0000-4000-8000-000000000002')
		);
		await render(DraftImportPage);
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('password reset (/reset-password) waits for form submission', async () => {
		window.history.replaceState(window.history.state, '', '/reset-password#token=reset-token-1');
		await render(ResetPasswordPage);
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});

	it('email verification (/verify-email) waits for code submission', async () => {
		vi.spyOn(page, 'url', 'get').mockReturnValue(
			new URL('http://localhost/verify-email?challenge=ch-1&email=person@example.com')
		);
		await render(VerifyEmailPage);
		await settle();
		expect(recorder.unexpectedMutations()).toEqual([]);
	});
});
