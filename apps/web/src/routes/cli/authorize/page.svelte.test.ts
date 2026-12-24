import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import AuthorizePage from './cli-authorize-page.svelte';

const mocks = (() => {
	type PageValue = { url: URL };
	type Subscriber<T> = (value: T) => void;

	const pageValue = $state<PageValue>({
		url: new URL('http://localhost/cli/authorize?user_code=CODE-A')
	});
	const authValue = {
		user: { id: 'user-1' },
		isLoading: false,
		isAuthenticated: true
	};
	const authStore = {
		subscribe(run: Subscriber<typeof authValue>) {
			run(authValue);
			return () => undefined;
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
		mocks.setPage('/cli/authorize?user_code=CODE-A');
		mocks.post.mockResolvedValue({ data: {}, error: null });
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
		await screen.getByText('Launch', { exact: true }).click();
		await screen.getByText('All workspaces', { exact: true }).click();
		await expect
			.element(
				screen.getByText(/cli:full access can also use account- and organization-level actions/)
			)
			.toBeVisible();
		await screen.getByRole('button', { name: 'Approve' }).click();

		expect(mocks.post).toHaveBeenCalledWith('/cli/auth/approve', {
			body: { user_code: 'CODE-A', name: 'Automation client', workspace_id: '' }
		});
	});
});
