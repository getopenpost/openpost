import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import AuthorizePage from './cli-authorize-page.svelte';
import '../../layout.css';

const mocks = (() => {
	type PageValue = { url: URL };
	type AuthValue = {
		user: { id: string } | null;
		isLoading: boolean;
		isAuthenticated: boolean;
	};
	type Subscriber<T> = (value: T) => void;

	const pageValue = $state<PageValue>({
		url: new URL('http://localhost/cli/authorize?user_code=CODE-A')
	});
	const authValue = $state<AuthValue>({
		user: { id: 'user-1' },
		isLoading: false,
		isAuthenticated: true
	});
	const subscribers = new Set<Subscriber<AuthValue>>();
	const authStore = {
		subscribe(run: Subscriber<AuthValue>) {
			subscribers.add(run);
			run({ ...authValue });
			return () => {
				subscribers.delete(run);
			};
		}
	};

	return {
		get: vi.fn(),
		post: vi.fn(),
		goto: vi.fn(),
		pageValue,
		authStore,
		workspace: {
			currentWorkspace: { id: 'workspace-a', name: 'Launch' },
			workspaces: [
				{ id: 'workspace-a', name: 'Launch' },
				{ id: 'workspace-b', name: 'Support' }
			]
		},
		setPage(path: string) {
			pageValue.url = new URL(path, 'http://localhost');
		},
		setAuth(next: Partial<AuthValue>) {
			Object.assign(authValue, next);
			for (const run of subscribers) run({ ...authValue });
		}
	};
})();

function renderAuthorizePage() {
	return render(AuthorizePage, {
		dependencies: {
			page: mocks.pageValue,
			auth: mocks.authStore,
			workspace: mocks.workspace,
			get: mocks.get,
			post: mocks.post,
			navigate: mocks.goto
		}
	});
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

describe('CLI authorization request identity', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		document.documentElement.dir = 'ltr';
		mocks.setAuth({ user: { id: 'user-1' }, isLoading: false, isAuthenticated: true });
		mocks.setPage('/cli/authorize?user_code=CODE-A');
		mocks.post.mockResolvedValue({ data: {}, error: null });
	});

	afterEach(() => {
		document.documentElement.dir = 'ltr';
	});

	it('ignores a late session response and submits the code for the displayed client', async () => {
		const codeA = deferred<{ data: { client_name: string }; error: null }>();
		const codeB = deferred<{ data: { client_name: string }; error: null }>();
		mocks.get.mockImplementation(
			(_path: string, options: { params: { query: { user_code: string } } }) =>
				options.params.query.user_code === 'CODE-A' ? codeA.promise : codeB.promise
		);
		const screen = await renderAuthorizePage();

		await vi.waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
		mocks.setPage('/cli/authorize?user_code=CODE-B');
		await vi.waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));

		codeB.resolve({ data: { client_name: 'Client B' }, error: null });
		await expect.element(screen.getByText('Client B')).toBeVisible();

		codeA.resolve({ data: { client_name: 'Client A' }, error: null });
		// The late response must be consumed before the absence check; awaiting the
		// request and then a macrotask gives its continuation its turn.
		await codeA.promise;
		await new Promise((resolve) => setTimeout(resolve, 0));
		await expect.element(screen.getByText('Client B')).toBeVisible();
		expect(screen.container.textContent).not.toContain('Client A');

		await screen.getByRole('button', { name: 'Approve' }).click();
		expect(mocks.post).toHaveBeenCalledWith('/cli/auth/approve', {
			body: { user_code: 'CODE-B', name: 'Client B', workspace_id: 'workspace-a' }
		});
	});

	it('allows a failed session load to be retried safely', async () => {
		mocks.get
			.mockResolvedValueOnce({
				data: null,
				error: { detail: 'pq: connection refused' },
				response: new Response(null, { status: 500 })
			})
			.mockResolvedValueOnce({ data: { client_name: 'Recovered client' }, error: null });
		const screen = await renderAuthorizePage();

		await expect.element(screen.getByText(/Could not load this access request/)).toBeVisible();
		expect(screen.container.textContent).not.toContain('pq:');
		await screen.getByRole('button', { name: 'Try again' }).click();

		await expect.element(screen.getByText('Recovered client')).toBeVisible();
		expect(mocks.get).toHaveBeenCalledTimes(2);
		expect(mocks.get).toHaveBeenLastCalledWith('/cli/auth/session', {
			params: { query: { user_code: 'CODE-A' } }
		});
	});

	it('offers no retry for a request that expired or was already answered', async () => {
		mocks.get.mockResolvedValue({
			data: null,
			error: { detail: 'cli auth session not found' },
			response: new Response(null, { status: 404 })
		});
		const screen = await renderAuthorizePage();

		await expect.element(screen.getByText(/expired or was already answered/)).toBeVisible();
		await expect.element(screen.getByRole('link', { name: 'Return to OpenPost' })).toBeVisible();
		await expect.element(screen.getByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
	});

	it('submits an explicit all-workspace boundary when selected', async () => {
		mocks.get.mockResolvedValue({ data: { client_name: 'Automation client' }, error: null });
		const screen = await renderAuthorizePage();

		await expect.element(screen.getByText('Automation client')).toBeVisible();
		await expect
			.element(screen.getByText(/cli:full access can still use account-level actions, but not/))
			.toBeVisible();
		await expect
			.element(
				screen.getByText(
					'Approving lets this device use Launch as you until it expires or you remove it.'
				)
			)
			.toBeVisible();
		await screen.getByText('Launch', { exact: true }).click();
		await screen.getByText('All workspaces', { exact: true }).click();
		await expect
			.element(
				screen.getByText(/cli:full access can also use account- and organization-level actions/)
			)
			.toBeVisible();
		await expect
			.element(
				screen.getByText(
					'Approving lets this device use your workspaces as you until it expires or you remove it.'
				)
			)
			.toBeVisible();
		await screen.getByRole('button', { name: 'Approve' }).click();

		expect(mocks.post).toHaveBeenCalledWith('/cli/auth/approve', {
			body: { user_code: 'CODE-A', name: 'Automation client', workspace_id: '' }
		});
	});

	it('shows the normalized code, device self-name, consequence, and Settings token link after approval', async () => {
		mocks.setPage('/cli/authorize?user_code=wxyz2345');
		mocks.get.mockResolvedValue({
			data: { client_name: 'OpenPost Mobile', client_os: 'ios', client_version: '1.4.0' },
			error: null
		});
		const screen = await renderAuthorizePage();

		await expect
			.element(
				screen.getByText(
					'Check that your device shows this code. Only approve if you just started this yourself.'
				)
			)
			.toBeVisible();
		await expect.element(screen.getByTestId('cli-authorize-code')).toHaveTextContent('WXYZ-2345');
		await expect.element(screen.getByText('Device calls itself')).toBeVisible();
		await expect.element(screen.getByText('OpenPost Mobile')).toBeVisible();
		await expect
			.element(
				screen.getByText(
					'Approving lets this device use Launch as you until it expires or you remove it.'
				)
			)
			.toBeVisible();
		expect(mocks.post).not.toHaveBeenCalled();

		await screen.getByRole('button', { name: 'Approve' }).click();

		await expect.element(screen.getByRole('heading', { name: 'Access approved' })).toBeVisible();
		await expect
			.element(
				screen.getByText('Remove this device anytime under CLI devices and API tokens in Settings.')
			)
			.toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Open CLI devices and API tokens' }))
			.toHaveAttribute('href', '/settings?tab=developer#api-tokens');
	});

	it('accepts a typed code without a URL parameter, normalizes it, and lets a wrong code be corrected', async () => {
		mocks.setPage('/cli/authorize');
		mocks.get
			.mockResolvedValueOnce({
				data: null,
				error: { detail: 'cli auth session not found' },
				response: new Response(null, { status: 404 })
			})
			.mockResolvedValueOnce({
				data: { client_name: 'openpost CLI', client_os: 'darwin' },
				error: null
			});
		const screen = await renderAuthorizePage();

		const field = screen.getByLabelText('Device code');
		await expect.element(field).toBeVisible();
		expect(mocks.get).not.toHaveBeenCalled();

		await field.fill('bad 1234');
		await screen.getByRole('button', { name: 'Continue' }).click();

		await expect
			.element(
				screen.getByText('That code is not valid or has expired. Check your device and try again.')
			)
			.toBeVisible();
		expect(mocks.get).toHaveBeenLastCalledWith('/cli/auth/session', {
			params: { query: { user_code: 'BAD1234' } }
		});

		await field.fill('  ab cd ef gh  ');
		await screen.getByRole('button', { name: 'Continue' }).click();

		await expect.element(screen.getByTestId('cli-authorize-code')).toHaveTextContent('ABCD-EFGH');
		expect(mocks.get).toHaveBeenLastCalledWith('/cli/auth/session', {
			params: { query: { user_code: 'ABCD-EFGH' } }
		});

		await screen.getByRole('button', { name: 'Approve' }).click();
		expect(mocks.post).toHaveBeenCalledWith('/cli/auth/approve', {
			body: { user_code: 'ABCD-EFGH', name: 'openpost CLI', workspace_id: 'workspace-a' }
		});
	});

	it('preserves the code across sign-in redirect and redirects cleanly without one', async () => {
		mocks.setAuth({ user: null, isLoading: false, isAuthenticated: false });
		mocks.setPage('/cli/authorize?user_code=WXYZ-2345');
		await renderAuthorizePage();

		expect(mocks.goto).toHaveBeenCalledWith(
			'/login?redirect=%2Fcli%2Fauthorize%3Fuser_code%3DWXYZ-2345'
		);
		expect(mocks.get).not.toHaveBeenCalled();

		mocks.goto.mockClear();
		mocks.setPage('/cli/authorize');
		await vi.waitFor(() =>
			expect(mocks.goto).toHaveBeenCalledWith('/login?redirect=%2Fcli%2Fauthorize')
		);
	});

	it('keeps the code left-to-right and avoids overflow at 320px in RTL', async () => {
		await page.viewport(320, 640);
		document.documentElement.dir = 'rtl';
		mocks.setPage('/cli/authorize?user_code=WXYZ-2345');
		mocks.get.mockResolvedValue({
			data: {
				client_name: 'VeryLongSelfDeclaredDeviceNameForNarrowPhoneVerification'
			},
			error: null
		});
		const screen = await renderAuthorizePage();

		const codeBox = screen.getByTestId('cli-authorize-code');
		await expect.element(codeBox).toBeVisible();
		expect(codeBox.element().querySelector('p')?.getAttribute('dir')).toBe('ltr');
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	});
});
