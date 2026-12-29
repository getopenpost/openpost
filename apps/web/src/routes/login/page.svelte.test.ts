import { authQueryKeys } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import LoginPage from './+page.svelte';
import '../layout.css';

afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.restoreAllMocks();
});

function login() {
	queryClient.setQueryData(authQueryKeys.configuration(), { work_account_sign_in: true });
	queryClient.setQueryData(authQueryKeys.oidcProviders(), []);
	return render(
		LoginPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('keeps sign-in available after a work account lookup fails without exposing server errors', async () => {
	const lookup = vi
		.spyOn(client, 'GET')
		.mockResolvedValueOnce({
			error: { detail: 'Internal upstream failure' },
			response: new Response(null, { status: 500 })
		})
		.mockRejectedValueOnce(new TypeError('Failed to fetch'));
	const screen = await login();
	await screen.getByText('Use a work account').click();
	await screen.getByLabelText('Work email').fill('alex@example.com');
	const submit = screen.getByRole('button', { name: 'Continue with SSO' });
	await submit.click();
	await expect.element(screen.getByRole('alert')).toHaveTextContent('Could not start sign-in');
	await submit.click();
	await expect.element(submit).toBeEnabled();
	expect(lookup).toHaveBeenCalledTimes(2);
	await expect.element(screen.getByRole('alert')).not.toHaveTextContent('Failed to fetch');
});

it('accepts a pasted authenticator code while keeping the passkey action idle', async () => {
	await page.viewport(320, 800);
	vi.spyOn(auth, 'login').mockResolvedValue({
		success: false,
		requiresMfa: true,
		mfaToken: 'challenge',
		mfaMethods: ['totp', 'recovery_code', 'passkey']
	});
	const pending = Promise.withResolvers<{ success: boolean }>();
	const verify = vi.spyOn(auth, 'verifyTOTP').mockReturnValue(pending.promise);
	const screen = await login();
	await screen.getByLabelText('Email', { exact: true }).fill('alex@example.com');
	await screen.getByLabelText('Password', { exact: true }).fill('passphrase');
	await screen.getByRole('button', { name: 'Sign in', exact: true }).click();
	const code = screen.getByLabelText('Authenticator code');
	await code.fill('123 456');
	await expect.element(code).toHaveValue('123456');
	await screen.getByRole('button', { name: 'Verify code' }).click();
	expect(verify).toHaveBeenCalledWith('challenge', '123456');
	await expect.element(screen.getByRole('button', { name: 'Use passkey' })).toBeDisabled();
	pending.resolve({ success: false });
	await expect.element(code).toBeEnabled();
});
