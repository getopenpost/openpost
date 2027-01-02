import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { goto } from '$app/navigation';
import { client, type User } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import FediverseCodeCallback from './fediverse-code-callback.svelte';

// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const user: User = {
	id: 'member',
	email: 'member@example.com',
	email_verified: true,
	username: 'member',
	display_name: 'Member',
	avatar_url: '',
	is_admin: false,
	is_managed: false,
	managed_organization_name: '',
	has_password: true,
	password_usable: true,
	composer_experience: 'unified',
	public_profile_visible_fields: [],
	legal_acceptance_required: false,
	public_profile_enabled: false,
	created_at: '2026-12-01T00:00:00Z'
};

afterEach(() => {
	auth.setUser(null);
	vi.restoreAllMocks();
	localStorage.clear();
});

it('keeps the code and the chosen server when the connection cannot be finished', async () => {
	await auth.setUser(user);
	localStorage.setItem('oauth_workspace_id', 'studio');
	localStorage.setItem('oauth_fediverse_provider', 'pixelfed');
	localStorage.setItem('oauth_fediverse_server', 'photos.example');
	const detail =
		'OpenPost could not connect this account because your Pixelfed server did not answer.';
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		error: { status: 424, detail },
		response: new Response(null, { status: 424 })
	});
	await render(FediverseCodeCallback, { provider: 'pixelfed' });
	const code = page.getByRole('textbox');
	await code.fill('pasted');
	const connect = page.getByRole('button');
	await connect.click();

	await expect.element(page.getByRole('alert')).toHaveTextContent(detail);
	await expect.element(code).toHaveValue('pasted');
	expect(goto).not.toHaveBeenCalled();
	await connect.click();
	await expect.poll(() => post.mock.calls.length).toBe(2);
	expect(post.mock.lastCall?.[1]).toMatchObject({
		body: { workspace_id: 'studio', server_name: 'photos.example', code: 'pasted' }
	});
});
