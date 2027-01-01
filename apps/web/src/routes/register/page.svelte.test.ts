import { authQueryKeys } from '@openpost/query-catalog';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { takeCarriedEmail } from '#lib/carried-email.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import RegisterPage from './+page.svelte';

afterEach(() => {
	cleanup();
	queryClient.clear();
});

it('says when a password is too short and stops as soon as it is long enough', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	queryClient.setQueryData(authQueryKeys.oidcProviders(), []);
	const screen = await render(RegisterPage);
	await screen.getByLabelText('Email', { exact: true }).fill('example@example.com');
	const password = screen.getByLabelText('Password', { exact: true });
	await password.fill('short');
	await screen.getByRole('button', { name: 'Create account' }).click();
	const tooShort = screen.getByText(m.auth_register_password_short());
	await expect.element(tooShort).toBeVisible();
	await expect.element(password).toHaveFocus();
	await password.fill('a long password');
	await expect.element(tooShort).not.toBeInTheDocument();
});

it('hands a typed email to sign-in once', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	queryClient.setQueryData(authQueryKeys.oidcProviders(), []);
	const screen = await render(RegisterPage);
	await screen.getByLabelText('Email', { exact: true }).fill('example@example.com');
	const signIn = screen.getByRole('link', { name: 'Sign in' });
	signIn.element().addEventListener('click', (event) => event.preventDefault());
	await signIn.click();
	expect(takeCarriedEmail()).toBe('example@example.com');
	expect(takeCarriedEmail()).toBe('');
});
