import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/query-core';
import { client, type User } from '#lib/api/client.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import {
	authQueryKeys,
	openPostBootstrapQueryKeys,
	type AppBootstrap
} from '@openpost/query-catalog';
import {
	captureQueryAuthorizationIdentity,
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	settleQueryUnauthorized
} from '#lib/query/authorization-boundary.ts';
import { createAuthStore, registerAuthQueryAuthorizationBoundary } from './auth';
import { m } from '#lib/paraglide/messages.js';

const apiMocks = {
	post: vi.fn()
};

const auth = createAuthStore({
	client: { GET: client.GET, POST: apiMocks.post },
	getPasskeyAssertion: vi.fn(),
	notificationInbox: { clear: vi.fn() },
	identifyTelemetryUser: vi.fn(),
	resetTelemetryIdentity: vi.fn()
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function workspace(id: string): AppBootstrap['workspaces'][number] {
	return {
		id,
		name: id,
		avatar_url: '',
		color: '#f97316',
		created_at: '2026-08-09T00:00:00Z',
		organization_id: '',
		organization_name: '',
		organization_role: 'owner',
		role: 'admin',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		sso_authenticated: false,
		sso_identity_linked: false,
		review_only_access: false,
		sso_required: false
	};
}

describe('auth recovery-code verification', () => {
	afterEach(() => {
		auth.clearLocal();
		apiMocks.post.mockReset();
	});

	it('submits the pending MFA token and authenticates after a valid recovery code', async () => {
		const user = {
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
			created_at: '2026-08-09T00:00:00Z'
		};
		apiMocks.post.mockResolvedValue({ data: { token: 'session-token', user } });

		const result = await auth.verifyRecoveryCode('mfa-challenge', 'ABCD-EFGH-JKMP-QRST');

		expect(result).toEqual({ success: true });
		expect(apiMocks.post).toHaveBeenCalledWith('/auth/login/recovery-code', {
			body: {
				mfa_token: 'mfa-challenge',
				code: 'ABCD-EFGH-JKMP-QRST'
			}
		});
		let current: { isAuthenticated: boolean; user: { id: string } | null } | undefined;
		const unsubscribe = auth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({
			isAuthenticated: true,
			user: { id: 'user-1' }
		});
	});

	it('keeps the pending login unauthenticated when the code is rejected', async () => {
		auth.clearLocal();
		apiMocks.post.mockResolvedValue({
			error: { status: 401, detail: 'invalid recovery code' },
			response: new Response(null, { status: 401 })
		});

		const result = await auth.verifyRecoveryCode('mfa-challenge', 'USED-CODE');

		expect(result).toEqual({ success: false, error: m.auth_login_recovery_code_failed() });
		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = auth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({ isAuthenticated: false, user: null });
	});

	it('passes on the second factor an account still owes after a mailed code', async () => {
		apiMocks.post.mockResolvedValueOnce({
			data: { requires_mfa: true, mfa_token: 'owed', mfa_methods: ['totp'] },
			response: new Response(null, { status: 200 })
		});

		await expect(auth.verifyEmail('challenge', '123456')).resolves.toEqual({
			success: false,
			requiresMfa: true,
			mfaToken: 'owed',
			mfaMethods: ['totp']
		});
	});

	it('clears authentication when the projected user becomes null', () => {
		auth.setUser({
			...userProfileDefaults,
			id: 'user-null-test',
			email: 'person@example.com',
			username: 'person',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		});

		auth.setUser(null);

		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = auth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({ isAuthenticated: false, user: null });
	});

	it('keeps the actor and asks to sign in again when a forced bootstrap reports an expired session', async () => {
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn().mockResolvedValue({ authenticated: false, user: null }),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});
		const user = {
			...userProfileDefaults,
			id: 'expiring-user',
			email: 'person@example.com',
			username: 'person',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		isolatedAuth.setUser(user);
		const projection = isolatedAuth.captureUserProjection(user.id);

		expect(
			isolatedAuth.projectBootstrap(
				{
					authenticated: false,
					user: null,
					workspaces: [],
					selected_workspace_id: null,
					selected_workspace_settings: null
				},
				projection
			)
		).toBe(false);

		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({
			isAuthenticated: true,
			sessionExpired: true,
			user: { id: user.id }
		});
		await isolatedAuth.initialize();
		isolatedAuth.subscribe((state) => {
			expect(state).toMatchObject({
				isLoading: false,
				sessionExpired: true,
				user: { id: user.id }
			});
		})();
	});

	it('preserves a newer same-actor projection when an older workspace bootstrap resolves', () => {
		const cache = new QueryClient();
		const initialUser: User = {
			id: 'same-actor',
			email: 'before@example.com',
			username: 'before',
			display_name: 'Before',
			avatar_url: '',
			composer_experience: 'specialized',
			public_profile_enabled: false,
			public_profile_visible_fields: [],
			is_admin: false,
			is_managed: false,
			has_password: false,
			password_usable: false,
			legal_acceptance_required: false,
			privacy_version: 'baseline-privacy',
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const bootstrapUser: User = {
			...initialUser,
			has_password: true,
			password_usable: true
		};
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: cache,
			resetWorkspaceState: vi.fn()
		});
		isolatedAuth.setUser(initialUser);
		const projection = isolatedAuth.captureUserProjection(initialUser.id);
		const staleBootstrap: AppBootstrap = {
			authenticated: true,
			user: bootstrapUser,
			workspaces: [workspace('workspace-after-password-change')],
			selected_workspace_id: 'workspace-after-password-change',
			selected_workspace_settings: null
		};
		const bootstrapKey = [
			'openpost',
			'v1',
			'app',
			'bootstrap',
			{ preferredWorkspaceId: 'workspace-after-password-change' }
		] as const;
		cache.setQueryData(bootstrapKey, staleBootstrap);
		cache.setQueryData(authQueryKeys.security(), {
			user: initialUser,
			passkeys: [],
			totp: { enabled: false },
			recovery_codes: { remaining: 0 }
		});

		const projectedUser: User = {
			...initialUser,
			email: 'after@example.com',
			username: 'after',
			terms_version: 'projected-terms'
		};
		delete projectedUser.privacy_version;
		isolatedAuth.setUser(projectedUser);

		expect(isolatedAuth.projectBootstrap(staleBootstrap, projection)).toBe(true);
		let current: { user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current?.user).toMatchObject({
			id: initialUser.id,
			email: 'after@example.com',
			username: 'after',
			has_password: true,
			password_usable: true,
			terms_version: 'projected-terms'
		});
		expect(current?.user).not.toHaveProperty('privacy_version');
		expect(cache.getQueryData(bootstrapKey)).toMatchObject({
			user: {
				email: 'after@example.com',
				username: 'after',
				has_password: true,
				password_usable: true,
				terms_version: 'projected-terms'
			},
			workspaces: [{ id: 'workspace-after-password-change' }],
			selected_workspace_id: 'workspace-after-password-change'
		});
		expect(cache.getQueryData(bootstrapKey)).not.toHaveProperty('user.privacy_version');
		expect(cache.getQueryData(authQueryKeys.security())).toMatchObject({
			user: {
				email: 'after@example.com',
				has_password: true,
				terms_version: 'projected-terms'
			}
		});
		expect(cache.getQueryData(authQueryKeys.security())).not.toHaveProperty('user.privacy_version');
	});

	it('accepts an authoritative bootstrap actor change and clears the prior workspace scope', () => {
		const clear = vi.fn();
		const resetWorkspaceState = vi.fn();
		const firstUser = {
			...userProfileDefaults,
			id: 'first-actor',
			email: 'first@example.com',
			username: 'first',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const secondUser = {
			...firstUser,
			id: 'second-actor',
			email: 'second@example.com'
		};
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear,
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState
		});
		isolatedAuth.setUser(firstUser);
		const projection = isolatedAuth.captureUserProjection(firstUser.id);

		expect(
			isolatedAuth.projectBootstrap(
				{
					authenticated: true,
					user: secondUser,
					workspaces: [workspace('second-workspace')],
					selected_workspace_id: 'second-workspace',
					selected_workspace_settings: null
				},
				projection
			)
		).toBe(false);

		let current: { user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current?.user).toMatchObject({
			id: secondUser.id,
			email: secondUser.email
		});
		expect(clear).toHaveBeenCalledTimes(1);
		expect(resetWorkspaceState).toHaveBeenCalledTimes(1);
	});

	it('clears anonymous query data before accepting a new account', async () => {
		const cache = new QueryClient();
		const clear = vi.fn(() => cache.clear());
		const resetWorkspaceState = vi.fn();
		const setQueriesData = vi.fn();
		const user = {
			...userProfileDefaults,
			id: 'user-2',
			email: 'next@example.com',
			username: 'next',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const post = vi.fn().mockResolvedValue({
			data: { user }
		});
		const isolatedAuth = createAuthStore({
			client: { GET: client.GET, POST: post },
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: cache.getQueriesData.bind(cache),
				getQueryState: cache.getQueryState.bind(cache),
				invalidateQueries: cache.invalidateQueries.bind(cache),
				clear,
				fetchQuery: vi.fn(),
				setQueryData: cache.setQueryData.bind(cache),
				setQueriesData
			},
			resetWorkspaceState
		});
		isolatedAuth.clearLocal();
		const anonymousKey = ['openpost', 'v1', 'public-profile', 'anonymous'];
		cache.setQueryData(anonymousKey, { username: 'anonymous' });
		expect(cache.getQueryData(anonymousKey)).toBeDefined();
		const authenticatedSnapshots: unknown[] = [];
		const stopObserving = isolatedAuth.subscribe((state) => {
			if (state.isAuthenticated) authenticatedSnapshots.push(cache.getQueryData(anonymousKey));
		});

		await expect(isolatedAuth.login('next@example.com', 'password')).resolves.toEqual({
			success: true
		});

		stopObserving();
		expect(authenticatedSnapshots).toEqual([undefined]);
		expect(cache.getQueryData(anonymousKey)).toBeUndefined();
		expect(clear).toHaveBeenCalledTimes(1);
		expect(resetWorkspaceState).toHaveBeenCalledTimes(1);

		const bootstrapKey = openPostBootstrapQueryKeys.app();
		cache.setQueryData(bootstrapKey, {
			authenticated: true,
			user,
			workspaces: [],
			selected_workspace_id: null,
			selected_workspace_settings: null
		});
		cache.setQueryData(authQueryKeys.security(), {
			user,
			passkeys: [],
			totp: { enabled: false },
			recovery_codes: { remaining: 0 }
		});
		isolatedAuth.setUser({ ...user, email: 'updated@example.com' });
		expect(cache.getQueryData(bootstrapKey)).toMatchObject({
			user: { email: 'updated@example.com' }
		});
		expect(cache.getQueryData(authQueryKeys.security())).toMatchObject({
			user: { email: 'updated@example.com' }
		});
	});

	function sessionExpiryHarness() {
		const clear = vi.fn();
		const resetWorkspaceState = vi.fn();
		const post = vi.fn();
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			client: { GET: client.GET, POST: post },
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear,
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState
		});
		const user = {
			...userProfileDefaults,
			id: 'expired-user',
			email: 'expired@example.com',
			username: 'expired',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		isolatedAuth.setUser(user);
		const restoreBoundary = registerAuthQueryAuthorizationBoundary(isolatedAuth);
		const current = () => {
			let state:
				| { isAuthenticated: boolean; sessionExpired: boolean; user: User | null }
				| undefined;
			isolatedAuth.subscribe((value) => {
				state = value;
			})();
			return state!;
		};
		return { isolatedAuth, user, post, clear, resetWorkspaceState, restoreBoundary, current };
	}

	it('keeps the open page and its pending mutations when a query reports a rejected session', async () => {
		const { isolatedAuth, user, post, clear, resetWorkspaceState, restoreBoundary, current } =
			sessionExpiryHarness();
		try {
			const pendingSave = captureQueryMutationSession();
			settleQueryUnauthorized(captureQueryAuthorizationIdentity());

			expect(current()).toMatchObject({
				isAuthenticated: true,
				sessionExpired: true,
				user: { id: user.id }
			});
			expect(clear).not.toHaveBeenCalled();
			expect(resetWorkspaceState).not.toHaveBeenCalled();

			post.mockResolvedValueOnce({ data: { user }, error: undefined });
			await expect(isolatedAuth.login(user.email, 'password')).resolves.toEqual({ success: true });

			expect(current()).toMatchObject({ isAuthenticated: true, sessionExpired: false });
			expect(queryMutationSessionIsCurrent(pendingSave)).toBe(true);
			expect(clear).not.toHaveBeenCalled();
		} finally {
			restoreBoundary();
		}
	});

	it('drops the expired account when a different person signs in', async () => {
		const { isolatedAuth, user, post, clear, restoreBoundary, current } = sessionExpiryHarness();
		try {
			const pendingSave = captureQueryMutationSession();
			settleQueryUnauthorized(captureQueryAuthorizationIdentity());
			post.mockResolvedValueOnce({
				data: { user: { ...user, id: 'someone-else', email: 'else@example.com' } },
				error: undefined
			});
			await isolatedAuth.login('else@example.com', 'password');

			expect(current()).toMatchObject({ sessionExpired: false, user: { id: 'someone-else' } });
			expect(queryMutationSessionIsCurrent(pendingSave)).toBe(false);
			expect(clear).toHaveBeenCalledTimes(1);
		} finally {
			restoreBoundary();
		}
	});

	it('tears down the expired account when the person leaves for the sign-in page', () => {
		const { isolatedAuth, clear, resetWorkspaceState, restoreBoundary, current } =
			sessionExpiryHarness();
		try {
			settleQueryUnauthorized(captureQueryAuthorizationIdentity());
			isolatedAuth.endExpiredSession();
		} finally {
			restoreBoundary();
		}
		expect(current()).toMatchObject({ isAuthenticated: false, sessionExpired: false, user: null });
		expect(clear).toHaveBeenCalledTimes(1);
		expect(resetWorkspaceState).toHaveBeenCalledTimes(1);
	});

	it('does not clear a new actor when an earlier logout request finishes', async () => {
		let resolveLogout!: () => void;
		const logoutResponse = new Promise<void>((resolve) => {
			resolveLogout = resolve;
		});
		const firstUser = {
			...userProfileDefaults,
			id: 'logout-first-user',
			email: 'first@example.com',
			username: 'first',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const secondUser = {
			...firstUser,
			id: 'logout-second-user',
			email: 'second@example.com'
		};
		const post = vi.fn();
		post.mockReturnValue(logoutResponse);
		const isolatedAuth = createAuthStore({
			client: {
				GET: client.GET,
				POST: post
			},
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});
		isolatedAuth.setUser(firstUser);
		const firstIdentity = isolatedAuth.captureIdentity();
		const logout = isolatedAuth.logout();
		await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/auth/logout'));
		isolatedAuth.setUser(secondUser);

		resolveLogout();
		await logout;

		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({
			isAuthenticated: true,
			user: { id: secondUser.id, email: secondUser.email }
		});
		expect(isolatedAuth.isIdentityCurrent(firstIdentity)).toBe(false);
	});

	it('still clears the same actor when their projection changes during logout', async () => {
		const logoutResponse = deferred<void>();
		const user = {
			...userProfileDefaults,
			id: 'logout-projected-user',
			email: 'before@example.com',
			username: 'projected',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const post = vi.fn();
		post.mockReturnValue(logoutResponse.promise);
		const isolatedAuth = createAuthStore({
			client: { GET: client.GET, POST: post },
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});
		isolatedAuth.setUser(user);
		const logout = isolatedAuth.logout();
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));

		isolatedAuth.setUser({ ...user, email: 'after@example.com' });
		logoutResponse.resolve();

		await expect(logout).resolves.toBe(true);
		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({ isAuthenticated: false, user: null });
	});

	it('serializes login responses before applying the newer actor', async () => {
		const firstResponse = deferred<unknown>();
		const secondResponse = deferred<unknown>();
		const post = vi
			.fn()
			.mockReturnValueOnce(firstResponse.promise)
			.mockResolvedValueOnce({})
			.mockReturnValueOnce(secondResponse.promise);
		const firstUser = {
			...userProfileDefaults,
			id: 'out-of-order-first',
			email: 'first@example.com',
			username: 'first',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const secondUser = {
			...firstUser,
			id: 'out-of-order-second',
			email: 'second@example.com'
		};
		const isolatedAuth = createAuthStore({
			client: { GET: client.GET, POST: post },
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});

		const firstLogin = isolatedAuth.login(firstUser.email, 'password');
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
		const secondLogin = isolatedAuth.login(secondUser.email, 'password');
		expect(post).toHaveBeenCalledTimes(1);
		firstResponse.resolve({ data: { user: firstUser } });
		await expect(firstLogin).resolves.toEqual({ success: false });
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
		secondResponse.resolve({ data: { user: secondUser } });
		await expect(secondLogin).resolves.toEqual({ success: true });

		let current: { user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current?.user).toMatchObject({
			id: secondUser.id,
			email: secondUser.email
		});
		expect(post.mock.calls.map(([path]) => path)).toEqual([
			'/auth/login',
			'/auth/logout',
			'/auth/login'
		]);
	});

	it('clears a superseded login session before a newer login can fail', async () => {
		const firstResponse = deferred<unknown>();
		const secondResponse = deferred<unknown>();
		const staleUser = {
			...userProfileDefaults,
			id: 'superseded-session-user',
			email: 'stale@example.com',
			username: 'stale',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const post = vi
			.fn()
			.mockReturnValueOnce(firstResponse.promise)
			.mockResolvedValueOnce({})
			.mockReturnValueOnce(secondResponse.promise);
		const isolatedAuth = createAuthStore({
			client: { GET: client.GET, POST: post },
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn(),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});

		const staleLogin = isolatedAuth.login(staleUser.email, 'password');
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
		const latestLogin = isolatedAuth.login('invalid@example.com', 'wrong-password');
		firstResponse.resolve({ data: { user: staleUser } });
		await expect(staleLogin).resolves.toEqual({ success: false });
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
		secondResponse.resolve({
			error: { status: 401, detail: 'invalid credentials' },
			response: new Response(null, { status: 401 })
		});

		await expect(latestLogin).resolves.toEqual({
			success: false,
			error: m.auth_login_invalid_credentials()
		});
		expect(post.mock.calls.map(([path]) => path)).toEqual([
			'/auth/login',
			'/auth/logout',
			'/auth/login'
		]);
		let current: { isAuthenticated: boolean; user: User | null } | undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({ isAuthenticated: false, user: null });
	});

	it('lets optional public routes render when bootstrap is unavailable', async () => {
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: {
				getQueriesData: vi.fn().mockReturnValue([]),
				getQueryState: vi.fn(),
				invalidateQueries: vi.fn(),
				clear: vi.fn(),
				fetchQuery: vi.fn().mockRejectedValue(new Error('bootstrap unavailable')),
				setQueryData: vi.fn(),
				setQueriesData: vi.fn()
			},
			resetWorkspaceState: vi.fn()
		});

		await isolatedAuth.initialize({ optional: true });

		let current:
			| {
					isLoading: boolean;
					isAuthenticated: boolean;
					initializationError: string;
			  }
			| undefined;
		const unsubscribe = isolatedAuth.subscribe((state) => {
			current = state;
		});
		unsubscribe();
		expect(current).toMatchObject({
			isLoading: false,
			isAuthenticated: false,
			initializationError: ''
		});
	});

	it('repairs a bootstrap response committed after its initialization was superseded', async () => {
		let resolveBootstrap!: (bootstrap: AppBootstrap) => void;
		const bootstrapPromise = new Promise<AppBootstrap>((resolve) => {
			resolveBootstrap = resolve;
		});
		const cache = new QueryClient();
		const initialUser = {
			...userProfileDefaults,
			id: 'same-user',
			email: 'before@example.com',
			username: 'same',
			public_profile_enabled: false,
			is_admin: false,
			is_managed: false,
			has_password: true,
			legal_acceptance_required: false,
			email_verified: true,
			created_at: '2026-08-09T00:00:00Z'
		};
		const isolatedAuth = createAuthStore({
			isBrowser: true,
			getPasskeyAssertion: vi.fn(),
			notificationInbox: { clear: vi.fn() },
			identifyTelemetryUser: vi.fn(),
			resetTelemetryIdentity: vi.fn(),
			queryClient: cache,
			appBootstrapQueryAPI: {
				getAppBootstrap: vi.fn(() => bootstrapPromise)
			},
			resetWorkspaceState: vi.fn()
		});
		isolatedAuth.setUser(initialUser);
		const initialization = isolatedAuth.initialize();
		isolatedAuth.setUser({ ...initialUser, email: 'after@example.com' });
		resolveBootstrap({
			authenticated: true,
			user: initialUser,
			workspaces: [workspace('stale-workspace')],
			selected_workspace_id: 'stale-workspace',
			selected_workspace_settings: null
		});
		await initialization;

		expect(
			cache.getQueryData(['openpost', 'v1', 'app', 'bootstrap', { preferredWorkspaceId: '' }])
		).toMatchObject({
			user: { email: 'after@example.com' },
			workspaces: [],
			selected_workspace_id: null
		});
	});
});

describe('auth query authorization boundary', () => {
	// resetModules makes the import below load the store's whole module graph
	// again, which takes several seconds alone and longer in a full parallel run.
	it(
		'leaves the query authorization boundary alone when the store is imported',
		{ timeout: 30_000 },
		async () => {
			vi.resetModules();
			const queryBoundary = await import('#lib/query/authorization-boundary.ts');
			const owner = { userID: 'existing-owner', epoch: 1 };
			const restore = queryBoundary.registerQueryAuthorizationBoundary({
				captureIdentity: () => owner,
				settleUnauthorized: () => {}
			});
			try {
				await import('./auth');
				expect(queryBoundary.captureQueryAuthorizationIdentity()).toEqual(owner);
			} finally {
				restore();
			}
		}
	);
});
