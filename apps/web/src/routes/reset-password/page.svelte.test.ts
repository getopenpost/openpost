import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import ResetPasswordPage from './+page.svelte';

const postMock = vi.spyOn(client, 'POST');
const initialHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;

beforeEach(() => {
	postMock.mockReset();
	window.history.replaceState(null, '', '/reset-password');
});

afterEach(() => {
	cleanup();
	window.history.replaceState(null, '', initialHref);
});

it('hides the password form and offers recovery actions when the reset link lacks a token', async () => {
	const screen = await render(ResetPasswordPage);

	await expect
		.element(screen.getByRole('alert'))
		.toHaveTextContent('This reset link is incomplete.');
	await expect
		.element(screen.getByLabelText('New password', { exact: true }))
		.not.toBeInTheDocument();
	await expect.element(screen.getByRole('link', { name: 'Request a new link' })).toBeVisible();
	await expect.element(screen.getByRole('link', { name: 'Sign in' })).toBeVisible();
});

it('strips the token fragment, toggles password visibility, validates live rules, and completes reset', async () => {
	window.history.replaceState(null, '', '/reset-password#token=secret-reset-token');
	postMock.mockImplementation(async () => ({
		data: {
			message: 'ok',
			ended: { sessions: 2, tokens: 3, apps: 1 },
			linked_sign_ins: ['GitHub', 'Google']
		},
		response: new Response()
	}));

	const screen = await render(ResetPasswordPage);
	expect(window.location.hash).toBe('');

	const newPassword = screen.getByLabelText('New password', { exact: true });
	const confirmPassword = screen.getByLabelText('Confirm new password');

	// Clicking Show password inside the field must not trigger a premature blur error.
	await newPassword.click();
	await screen.getByRole('button', { name: 'Show password' }).first().click();
	await expect.element(newPassword).toHaveAttribute('type', 'text');
	await expect.element(screen.getByText('This field is required.')).not.toBeInTheDocument();

	await newPassword.fill('a strong passphrase');
	await confirmPassword.fill('different passphrase');
	await screen.getByRole('button', { name: 'Reset password' }).click();

	const mismatch = screen.getByText('Passwords do not match');
	await expect.element(mismatch).toBeVisible();
	await expect.element(confirmPassword).toHaveAttribute('aria-invalid', 'true');

	await confirmPassword.fill('a strong passphrase');
	await expect.element(mismatch).not.toBeInTheDocument();
	await expect.element(confirmPassword).not.toHaveAttribute('aria-invalid', 'true');

	await screen.getByRole('button', { name: 'Reset password' }).click();
	await expect.element(screen.getByRole('heading', { name: 'Password reset' })).toBeVisible();
	await expect
		.element(screen.getByText('Your password changed. You’re signed out everywhere.'))
		.toBeVisible();
	expect(
		screen
			.getByRole('listitem')
			.elements()
			.map((line) => line.textContent)
	).toEqual([
		'API tokens ended: 3',
		'Connected apps ended: 1',
		'You can still sign in with GitHub or Google.'
	]);
	await expect
		.element(screen.getByRole('link', { name: 'Sign in with your new password' }))
		.toBeVisible();
	expect(postMock).toHaveBeenCalledWith('/auth/password-reset/confirm', {
		body: { token: 'secret-reset-token', new_password: 'a strong passphrase' }
	});
});

it('confirms the new password on a server that does not say what it ended', async () => {
	window.history.replaceState(null, '', '/reset-password#token=secret-reset-token');
	postMock.mockImplementation(async () => ({ data: { message: 'ok' }, response: new Response() }));

	const screen = await render(ResetPasswordPage);
	await screen.getByLabelText('New password', { exact: true }).fill('a strong passphrase');
	await screen.getByLabelText('Confirm new password').fill('a strong passphrase');
	await screen.getByRole('button', { name: 'Reset password' }).click();
	await expect.element(screen.getByRole('heading', { name: 'Password reset' })).toBeVisible();
	await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

it('offers a link to request a new reset email when the server rejects the token', async () => {
	window.history.replaceState(null, '', '/reset-password#token=expired-token');
	postMock.mockImplementation(async () => ({
		error: { detail: 'Reset link has expired.' },
		response: new Response(null, { status: 400 })
	}));

	const screen = await render(ResetPasswordPage);
	await screen.getByLabelText('New password', { exact: true }).fill('a strong passphrase');
	await screen.getByLabelText('Confirm new password').fill('a strong passphrase');
	await screen.getByRole('button', { name: 'Reset password' }).click();

	await expect.element(screen.getByRole('alert')).toHaveTextContent('Reset link has expired.');
	await expect.element(screen.getByRole('link', { name: 'Request a new link' })).toBeVisible();
});

it('stops asking for a password when the link was cut short', async () => {
	window.history.replaceState(null, '', '/reset-password#token=cut');
	postMock.mockImplementation(async () => ({
		error: { detail: 'validation failed' },
		response: new Response(null, { status: 422 })
	}));

	const screen = await render(ResetPasswordPage);
	await screen.getByLabelText('New password', { exact: true }).fill('a strong passphrase');
	await screen.getByLabelText('Confirm new password').fill('a strong passphrase');
	await screen.getByRole('button', { name: 'Reset password' }).click();

	await expect
		.element(screen.getByRole('alert'))
		.toHaveTextContent('This reset link is incomplete.');
	await expect
		.element(screen.getByRole('button', { name: 'Reset password' }))
		.not.toBeInTheDocument();
});
