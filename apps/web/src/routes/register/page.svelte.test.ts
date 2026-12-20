import { authQueryKeys } from '@openpost/query-catalog';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { queryClient } from '#lib/query/client.ts';
import RegisterPage from './+page.svelte';

afterEach(() => {
	cleanup();
	queryClient.clear();
});

it('clears the password mismatch as soon as the confirmation is corrected', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	queryClient.setQueryData(authQueryKeys.oidcProviders(), []);
	const screen = await render(RegisterPage);
	await screen.getByLabelText('Email', { exact: true }).fill('example@example.com');
	await screen.getByLabelText('Password', { exact: true }).fill('a long password');
	const confirmation = screen.getByLabelText('Confirm password');
	await confirmation.fill('a different password');
	await screen.getByRole('button', { name: 'Create account' }).click();
	const mismatch = screen.getByText('Passwords do not match');
	await expect.element(mismatch).toBeVisible();
	await expect.element(confirmation).toHaveFocus();
	await confirmation.fill('a long password');
	await expect.element(mismatch).not.toBeInTheDocument();
});
