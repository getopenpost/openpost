import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('invitation acceptance refresh recovery', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		queryClient.clear();
		auth.clearLocal();
		await auth.setUser(user);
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
			page: { url: new URL('http://localhost/invite?token=remount-token-0001') },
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
