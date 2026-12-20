import { authQueryKeys } from '@openpost/query-catalog';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import VerifyEmailPage from './+page.svelte';

const { mockPage, gotoMock } = vi.hoisted(() => ({
	mockPage: { url: new URL('http://localhost/verify-email') },
	gotoMock: vi.fn()
}));

// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({ page: mockPage }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto: gotoMock }));

const getMock = vi.spyOn(client, 'GET');
const verifyEmailMock = vi.spyOn(auth, 'verifyEmail');
const resendMock = vi.spyOn(auth, 'resendEmailVerification');
const initialHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;

function setVerifyUrl(search = '') {
	const path = `/verify-email${search}`;
	window.history.replaceState(null, '', path);
	mockPage.url = new URL(window.location.href);
}

beforeEach(() => {
	queryClient.clear();
	getMock.mockReset();
	verifyEmailMock.mockReset();
	resendMock.mockReset();
	gotoMock.mockReset();
	gotoMock.mockResolvedValue(undefined);
});

afterEach(() => {
	cleanup();
	queryClient.clear();
	window.history.replaceState(null, '', initialHref);
});

it('shows the recovery link without querying auth configuration when challenge is missing', async () => {
	setVerifyUrl('');
	const screen = await render(VerifyEmailPage);

	await expect.element(screen.getByRole('alert')).toBeVisible();
	await expect.element(screen.getByRole('link', { name: 'Back to sign in' })).toBeVisible();
	expect(getMock).not.toHaveBeenCalled();
});

it('normalizes pasted formatted codes with spaces and enables verification', async () => {
	setVerifyUrl('?challenge=ch-1&email=founder%40example.com&delivery=sent');
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			purchase_choice_required: false
		},
		response: new Response()
	}));
	verifyEmailMock.mockResolvedValue({ success: true });

	const screen = await render(VerifyEmailPage);
	const codeInput = screen.getByLabelText('Verification code');
	const submitButton = screen.getByRole('button', { name: 'Verify email' });

	await codeInput.fill('123 456');
	await expect.element(codeInput).toHaveValue('123456');
	await expect.element(submitButton).toBeEnabled();
	await expect.element(screen.getByRole('link', { name: 'Back to sign in' })).toBeVisible();

	await submitButton.click();
	expect(verifyEmailMock).toHaveBeenCalledWith('ch-1', '123456');
	expect(gotoMock).toHaveBeenCalledOnce();
});

it('does not stack duplicate delivery failure notices when resend fails delivery', async () => {
	setVerifyUrl('?challenge=ch-1&email=founder%40example.com&delivery=failed');
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			purchase_choice_required: false
		},
		response: new Response()
	}));
	resendMock.mockResolvedValue({
		success: false,
		requiresEmailVerification: true,
		emailVerificationID: 'ch-2',
		emailVerificationEmail: 'founder@example.com',
		emailDeliveryStatus: 'failed'
	});

	const screen = await render(VerifyEmailPage);
	await screen.getByRole('button', { name: 'Send a new code' }).click();

	await expect.element(screen.getByRole('alert')).toHaveTextContent(/We could not send the code/);
	expect(document.querySelectorAll('[data-slot="inline-notice"]').length).toBe(1);
});

it('clears resending state, resets countdown, and focuses the code input after a successful resend', async () => {
	setVerifyUrl('?challenge=ch-1&email=founder%40example.com&delivery=failed');
	queryClient.setQueryData(authQueryKeys.configuration(), {
		registration_enabled: true,
		purchase_choice_required: false
	});
	getMock.mockImplementation(async () => ({
		data: {
			registration_enabled: true,
			purchase_choice_required: false
		},
		response: new Response()
	}));
	resendMock.mockResolvedValue({
		success: false,
		requiresEmailVerification: true,
		emailVerificationID: 'ch-2',
		emailVerificationEmail: 'founder@example.com',
		emailDeliveryStatus: 'sent'
	});
	gotoMock.mockImplementation(async (nextUrl: string) => {
		window.history.replaceState(null, '', nextUrl);
		mockPage.url = new URL(window.location.href);
	});

	const screen = await render(VerifyEmailPage);
	const codeInput = screen.getByLabelText('Verification code');
	await codeInput.fill('999999');
	await screen.getByRole('button', { name: 'Send a new code' }).click();

	await expect.element(screen.getByRole('button', { name: /Send a new code in/ })).toBeDisabled();
	await expect.element(codeInput).toHaveValue('');
	await expect.element(codeInput).toBeEnabled();
	await expect.element(codeInput).toHaveFocus();
});
