import { authQueryKeys } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import LoginPage from './+page.svelte';

// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({
	page: {
		url: new URL('http://localhost/login'),
		state: { secondFactor: { token: 'owed', methods: ['totp'] } }
	}
}));

it('asks for the second factor still owed after a mailed code', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {});
	queryClient.setQueryData(authQueryKeys.oidcProviders(), []);
	const verify = vi.spyOn(auth, 'verifyTOTP').mockResolvedValue({ success: false });
	const screen = await render(
		LoginPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);

	await screen.getByLabelText('Authenticator code').fill('123456');
	await screen.getByRole('button', { name: 'Verify code' }).click();
	expect(verify).toHaveBeenCalledWith('owed', '123456');
});
