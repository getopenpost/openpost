import { QueryClientProvider } from '@tanstack/svelte-query';
import { authQueryKeys } from '@openpost/query-catalog';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import ForgotPasswordPage from './+page.svelte';

const getMock = vi.spyOn(client, 'GET');
const postMock = vi.spyOn(client, 'POST');

function renderPage() {
	return render(
		ForgotPasswordPage,
		{},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: queryClient }
		}
	);
}

beforeEach(() => {
	queryClient.clear();
	getMock.mockReset();
	postMock.mockReset();
});

afterEach(() => {
	cleanup();
	queryClient.clear();
});

it('trims email on submit and transitions to the privacy-preserving confirmation screen', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		password_reset_enabled: true,
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			password_reset_enabled: true,
			purchase_choice_required: false
		},
		response: new Response()
	}));
	postMock.mockImplementation(async () => ({
		data: { message: 'ok' },
		response: new Response()
	}));

	const screen = await renderPage();
	await screen.getByLabelText('Email').fill('  founder@example.com  ');
	await screen.getByRole('button', { name: 'Send reset link' }).click();

	await expect.element(screen.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await expect.element(screen.getByRole('link', { name: 'Sign in' })).toBeVisible();
	expect(postMock).toHaveBeenCalledWith('/auth/password-reset/request', {
		body: { email: 'founder@example.com' }
	});
});

it('recovers from network failures and clears the error when the email is edited', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		password_reset_enabled: true,
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			password_reset_enabled: true,
			purchase_choice_required: false
		},
		response: new Response()
	}));
	postMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

	const screen = await renderPage();
	const emailInput = screen.getByLabelText('Email');
	const submitButton = screen.getByRole('button', { name: 'Send reset link' });
	await emailInput.fill('founder@example.com');
	await submitButton.click();

	const alert = screen.getByRole('alert');
	await expect.element(alert).toBeVisible();
	await expect.element(submitButton).toBeEnabled();

	await emailInput.fill('founder2@example.com');
	await expect.element(alert).not.toBeInTheDocument();
});

it('hides the form and shows support info when email resets are unavailable', async () => {
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		password_reset_enabled: false,
		support_email: 'help@example.com',
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			password_reset_enabled: false,
			support_email: 'help@example.com',
			purchase_choice_required: false
		},
		response: new Response()
	}));

	const screen = await renderPage();
	await expect.element(screen.getByText(/Email resets are off/)).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: /help@example\.com/ }))
		.toHaveAttribute('href', 'mailto:help@example.com');
	await expect
		.element(screen.getByRole('button', { name: 'Send reset link' }))
		.not.toBeInTheDocument();
	await expect.element(screen.getByRole('link', { name: 'Sign in' })).toBeVisible();
});
