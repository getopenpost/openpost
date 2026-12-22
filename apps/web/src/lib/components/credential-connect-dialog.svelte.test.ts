import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import CredentialConnectDialog, { type CredentialField } from './credential-connect-dialog.svelte';

it('moves focus to the missing credential and lets Enter retry after correction', async () => {
	const fields = $state<CredentialField[]>([
		{ id: 'handle', label: 'Handle', value: '' },
		{ id: 'password', label: 'App password', kind: 'password', value: '' }
	]);
	const onSubmit = vi.fn();
	await render(CredentialConnectDialog, {
		open: true,
		platform: 'bluesky',
		title: 'Connect Bluesky',
		fields,
		loading: false,
		error: '',
		onSubmit,
		onErrorDismiss: vi.fn()
	});

	await page.getByLabelText('Handle').fill('sample.bsky.social');
	await userEvent.keyboard('{Enter}');
	const password = page.getByLabelText('App password');
	await expect.element(password).toHaveAttribute('aria-invalid', 'true');
	expect(onSubmit).not.toHaveBeenCalled();
	await expect.element(password).toHaveFocus();
	await userEvent.keyboard('sample');
	await expect.element(password).toHaveAttribute('type', 'password');
	await page.getByRole('button', { name: 'Show password' }).click();
	await expect.element(password).toHaveAttribute('type', 'text');
	await expect.element(password).toHaveValue('sample');
	await page.getByRole('button', { name: 'Hide password' }).click();
	await expect.element(password).toHaveAttribute('type', 'password');
	await password.click();
	await userEvent.keyboard('{Enter}');
	expect(onSubmit).toHaveBeenCalledTimes(1);
});
