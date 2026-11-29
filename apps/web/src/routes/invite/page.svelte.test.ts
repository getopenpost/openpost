import { beforeEach, describe, expect, it, vi } from 'vitest';
import { userProfileDefaults } from '$lib/test-fixtures/user-profile';
import { render } from 'vitest-browser-svelte';
import { readable } from 'svelte/store';
import type { Workspace } from '$lib/api/client';
import { queryClient } from '$lib/query/client';
import { auth } from '$lib/stores/auth';
import InvitePage from './invite-page.svelte';
import '../layout.css';

const user = {
	...userProfileDefaults,
	id: 'invite-user',
	email: 'invite@example.com',
	username: 'invite-user',
	public_profile_enabled: false,
	is_admin: false,
	is_managed: false,
	has_password: true,
	legal_acceptance_required: false,
	email_verified: true,
	created_at: '2026-09-02T12:00:00Z'
};

const acceptedWorkspace = {
	id: 'accepted-workspace',
	name: 'Accepted Workspace',
	organization_id: 'accepted-organization',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	created_at: '2026-09-02T12:00:00Z',
	avatar_url: '',
	color: '',
	organization_name: 'Accepted Organization',
	role: 'editor',
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true
} satisfies Workspace;

describe('invitation acceptance refresh recovery', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		queryClient.clear();
		auth.clearLocal();
		auth.setUser(user);
	});

	it('retries a failed workspace refresh without accepting the invitation twice', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const post = vi.fn().mockResolvedValue({
			data: {
				workspace_id: acceptedWorkspace.id,
				workspace_name: acceptedWorkspace.name,
				role: 'editor',
				accepted: true
			},
			error: null
		});
		// SAFETY: This mutable fixture models only the typed Workspace collection used by the page.
		const workspace = {
			workspaces: [] as Workspace[],
			loadWorkspaces: vi
				.fn()
				.mockRejectedValueOnce(new Error('Workspace refresh unavailable'))
				.mockImplementationOnce(async () => {
					workspace.workspaces = [acceptedWorkspace];
					return {
						authenticated: true,
						user,
						workspaces: [acceptedWorkspace],
						selected_workspace_id: acceptedWorkspace.id,
						selected_workspace_settings: null
					};
				})
		};
		const screen = await render(InvitePage, {
			dependencies: {
				page: readable({ url: new URL('http://localhost/invite?token=accepted-token') }),
				auth,
				workspace,
				get: vi.fn().mockResolvedValue({ data: undefined, error: { status: 404 } }),
				post,
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect
			.element(screen.getByRole('heading', { name: 'You joined Accepted Workspace' }))
			.toBeVisible();
		const refreshError = screen.getByTestId('invite-workspace-refresh-error');
		await expect.element(refreshError).toBeVisible();

		await refreshError.getByRole('button', { name: 'Try again' }).click();

		await expect.element(refreshError).not.toBeInTheDocument();
		await expect.element(screen.getByRole('link', { name: 'Open workspace' })).toBeVisible();
		expect(post).toHaveBeenCalledOnce();
		expect(workspace.loadWorkspaces).toHaveBeenCalledTimes(2);
	});

	it('accepts once across a remount and finishes on the joined workspace', async () => {
		const post = vi.fn().mockResolvedValue({
			data: {
				workspace_id: acceptedWorkspace.id,
				workspace_name: acceptedWorkspace.name,
				role: 'editor',
				accepted: true
			},
			error: null
		});
		const workspace = {
			workspaces: [acceptedWorkspace],
			loadWorkspaces: vi.fn().mockResolvedValue({
				authenticated: true,
				user,
				workspaces: [acceptedWorkspace],
				selected_workspace_id: acceptedWorkspace.id,
				selected_workspace_settings: null
			})
		};
		const dependencies = {
			page: readable({ url: new URL('http://localhost/invite?token=remount-token-0001') }),
			auth,
			workspace,
			get: vi.fn().mockResolvedValue({ data: undefined, error: { status: 404 } }),
			post,
			navigate: vi.fn(),
			cache: queryClient
		};

		const first = await render(InvitePage, { dependencies });
		first.unmount();
		const second = await render(InvitePage, { dependencies });

		await expect
			.element(second.getByRole('heading', { name: 'You joined Accepted Workspace' }))
			.toBeVisible();
		await expect.element(second.getByTestId('invite-error')).not.toBeInTheDocument();
		expect(post).toHaveBeenCalledOnce();
	});
});

describe('invitation landing for someone signed out', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		queryClient.clear();
		auth.clearLocal();
	});

	it('names the inviter and workspace and carries the invitation through sign-up', async () => {
		const get = vi.fn().mockResolvedValue({
			data: {
				workspace_name: 'Acme Launch',
				inviter_name: 'Rodrigo',
				email: 'new@example.com',
				role: 'editor',
				status: 'pending'
			},
			error: undefined
		});
		const screen = await render(InvitePage, {
			dependencies: {
				page: readable({ url: new URL('http://localhost/invite?token=landing-token-0001') }),
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get,
				post: vi.fn(),
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect.element(screen.getByRole('heading', { name: 'Join Acme Launch' })).toBeVisible();
		await expect
			.element(screen.getByText('Rodrigo invited new@example.com to join as Editor.'))
			.toBeVisible();
		const createAccount = screen.getByRole('link', { name: 'Create account' });
		await expect.element(createAccount).toBeVisible();
		const href = new URL(createAccount.element().getAttribute('href') ?? '', 'http://localhost');
		expect(href.pathname).toBe('/register');
		expect(href.searchParams.get('redirect')).toBe('/invite?token=landing-token-0001');
		await expect.element(screen.getByRole('link', { name: 'Sign in' })).toBeVisible();
	});
});
