import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import { render } from 'vitest-browser-svelte';
import type { Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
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
	organization_role: 'owner',
	role: 'editor',
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
} satisfies Workspace;

function pendingPreview(
	overrides: Partial<{
		workspace_name: string;
		inviter_name: string;
		email: string;
		role: string;
		status: 'pending' | 'accepted' | 'revoked' | 'expired';
	}> = {}
) {
	return {
		workspace_name: acceptedWorkspace.name,
		inviter_name: 'Rodrigo',
		email: user.email,
		role: 'editor',
		status: 'pending' as const,
		...overrides
	};
}

describe('signed-in invitation confirmation', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		document.documentElement.dir = 'ltr';
		queryClient.clear();
		auth.clearLocal();
		await auth.setUser(user);
	});

	afterEach(() => {
		document.documentElement.dir = 'ltr';
	});

	it('waits for an explicit click before accepting a token invitation, then joins and switches workspace', async () => {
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
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?token=confirm-token-0001') },
				auth,
				workspace,
				get: vi.fn().mockResolvedValue({ data: pendingPreview() }),
				post,
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect
			.element(screen.getByRole('heading', { name: 'Join Accepted Workspace' }))
			.toBeVisible();
		await expect.element(screen.getByText('Rodrigo')).toBeVisible();
		await expect.element(screen.getByText('Editor')).toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Not now' }))
			.toHaveAttribute('href', '/');
		expect(post).not.toHaveBeenCalled();

		await screen.getByRole('button', { name: 'Join workspace' }).click();

		await expect
			.element(screen.getByRole('heading', { name: 'You joined Accepted Workspace' }))
			.toBeVisible();
		expect(post).toHaveBeenCalledOnce();
		expect(post).toHaveBeenCalledWith('/workspace-invitations/accept', {
			body: { token: 'confirm-token-0001' }
		});
		expect(workspace.loadWorkspaces).toHaveBeenCalledWith(acceptedWorkspace.id, expect.any(Object));
	});

	it('accepts once across a remount after the click and finishes on the joined workspace', async () => {
		const acceptDeferred = Promise.withResolvers<{
			data: { workspace_id: string; workspace_name: string; role: string; accepted: boolean };
			error: null;
		}>();
		const post = vi.fn().mockReturnValue(acceptDeferred.promise);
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
			page: { url: new URL('http://localhost/invite?token=remount-token-0001') },
			auth,
			workspace,
			get: vi.fn().mockResolvedValue({ data: pendingPreview() }),
			post,
			navigate: vi.fn(),
			cache: queryClient
		};

		const first = await render(InvitePage, { dependencies });
		await expect.element(first.getByRole('button', { name: 'Join workspace' })).toBeVisible();
		expect(post).not.toHaveBeenCalled();

		await first.getByRole('button', { name: 'Join workspace' }).click();
		expect(post).toHaveBeenCalledOnce();

		first.unmount();
		const second = await render(InvitePage, { dependencies });
		acceptDeferred.resolve({
			data: {
				workspace_id: acceptedWorkspace.id,
				workspace_name: acceptedWorkspace.name,
				role: 'editor',
				accepted: true
			},
			error: null
		});

		await expect
			.element(second.getByRole('heading', { name: 'You joined Accepted Workspace' }))
			.toBeVisible();
		await expect.element(second.getByTestId('invite-error')).not.toBeInTheDocument();
		expect(post).toHaveBeenCalledOnce();
	});

	it('previews notification links by ID and accepts only after clicking Join workspace', async () => {
		const get = vi.fn().mockResolvedValue({
			data: pendingPreview({ workspace_name: 'Agency Studio', role: 'approver' })
		});
		const post = vi.fn().mockResolvedValue({
			data: {
				workspace_id: 'agency-ws',
				workspace_name: 'Agency Studio',
				role: 'approver',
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
				selected_workspace_id: 'agency-ws',
				selected_workspace_settings: null
			})
		};
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?id=inv-notification-1') },
				auth,
				workspace,
				get,
				post,
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect.element(screen.getByRole('heading', { name: 'Join Agency Studio' })).toBeVisible();
		await expect.element(screen.getByText('Rodrigo')).toBeVisible();
		await expect.element(screen.getByText('Approver')).toBeVisible();
		expect(get).toHaveBeenCalledWith('/workspace-invitations/{id}/preview', {
			params: { path: { id: 'inv-notification-1' } }
		});
		expect(post).not.toHaveBeenCalled();

		await screen.getByRole('button', { name: 'Join workspace' }).click();

		await expect
			.element(screen.getByRole('heading', { name: 'You joined Agency Studio' }))
			.toBeVisible();
		await expect.element(screen.getByRole('link', { name: 'Connect your accounts' })).toBeVisible();
		expect(post).toHaveBeenCalledWith('/workspace-invitations/{id}/accept', {
			params: { path: { id: 'inv-notification-1' } }
		});
	});

	it('shows an account mismatch notice without leaking details when preview by ID returns 403', async () => {
		const post = vi.fn();
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?id=inv-other-user') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get: vi.fn().mockResolvedValue({
					data: undefined,
					error: { detail: 'workspace invitation belongs to a different email address' },
					response: new Response(null, { status: 403 })
				}),
				post,
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect
			.element(
				screen.getByText(
					'This invitation is for a different email address. You’re signed in as invite@example.com.'
				)
			)
			.toBeVisible();
		await expect.element(screen.getByRole('button', { name: 'Use another account' })).toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Not now' }))
			.toHaveAttribute('href', '/');
		expect(post).not.toHaveBeenCalled();
	});

	it('fits at 320px in RTL when confirming an invitation', async () => {
		await page.viewport(320, 640);
		document.documentElement.dir = 'rtl';
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?token=narrow-confirm-token-01') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get: vi.fn().mockResolvedValue({
					data: pendingPreview({
						workspace_name: 'International Launch Workspace',
						email: user.email
					})
				}),
				post: vi.fn(),
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect.element(screen.getByRole('button', { name: 'Join workspace' })).toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	});
});

describe('invitation landing for someone signed out', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		queryClient.clear();
		auth.clearLocal();
	});

	const email = 'alexandra.marketing.operations@international.example.com';

	async function renderLanding(status: 'expired' | 'pending') {
		return render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?token=landing-token-0001') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get: vi.fn().mockResolvedValue({
					data: {
						workspace_name: 'Acme Launch',
						inviter_name: 'Rodrigo',
						email,
						role: 'editor',
						status
					}
				}),
				post: vi.fn(),
				navigate: vi.fn(),
				cache: queryClient
			}
		});
	}

	it('offers a way home instead of asking someone to join an expired invitation', async () => {
		const screen = await renderLanding('expired');
		await expect.element(screen.getByText(/expired or was withdrawn/)).toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Return to OpenPost' }))
			.toHaveAttribute('href', '/');
		await expect
			.element(screen.getByRole('heading', { name: 'Join Acme Launch' }))
			.not.toBeInTheDocument();
	});

	it.each([
		['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch'))],
		[
			'a server error',
			() => Promise.resolve({ error: {}, response: new Response(null, { status: 503 }) })
		]
	])('checks again after %s instead of calling the invitation invalid', async (_, fail) => {
		const get = vi
			.fn()
			.mockImplementationOnce(fail)
			.mockResolvedValue({
				data: {
					workspace_name: 'Acme Launch',
					inviter_name: 'Rodrigo',
					email,
					role: 'editor',
					status: 'pending'
				}
			});
		const screen = await render(InvitePage, {
			dependencies: {
				page: { url: new URL('http://localhost/invite?token=landing-token-0001') },
				auth,
				workspace: { workspaces: [], loadWorkspaces: vi.fn() },
				get,
				post: vi.fn(),
				navigate: vi.fn(),
				cache: queryClient
			}
		});

		await expect.element(screen.getByText(/Check your connection/)).toBeVisible();
		expect(screen.container.textContent).not.toContain('isn’t valid');
		await screen.getByRole('button', { name: 'Try again' }).click();
		await expect.element(screen.getByRole('heading', { name: 'Join Acme Launch' })).toBeVisible();
	});

	it('shows invitation details on a narrow phone and preserves both sign-up and sign-in redirects', async () => {
		await page.viewport(320, 640);
		const screen = await renderLanding('pending');

		await expect.element(screen.getByRole('heading', { name: 'Join Acme Launch' })).toBeVisible();
		await expect.element(screen.getByText('Rodrigo')).toBeVisible();
		await expect.element(screen.getByText(email)).toBeVisible();
		await expect.element(screen.getByText('Editor')).toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
		for (const [name, path] of [
			['Create account', '/register'],
			['Sign in', '/login']
		] as const) {
			const link = screen.getByRole('link', { name });
			await expect.element(link).toBeVisible();
			const href = new URL(link.element().getAttribute('href') ?? '', 'http://localhost');
			expect(href.pathname).toBe(path);
			expect(href.searchParams.get('redirect')).toBe('/invite?token=landing-token-0001');
		}
	});
});
