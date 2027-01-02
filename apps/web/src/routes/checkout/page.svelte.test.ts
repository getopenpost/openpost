import { QueryClientProvider } from '@tanstack/svelte-query';
import type { InitializePaddleOptions, PaddleEventData } from '@paddle/paddle-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page as browser } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { goto } from '$app/navigation';
import { client, type User } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import CheckoutPage from './+page.svelte';
import '../layout.css';

const { route, paddle } = vi.hoisted(() => ({
	route: { url: new URL('http://localhost/checkout?plan=founder&billing_period=monthly') },
	paddle: {
		notify: (_event: PaddleEventData) => {},
		initialize: vi.fn(),
		checkout: { open: vi.fn(), updateCheckout: vi.fn(), close: vi.fn() }
	}
}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({ page: route }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('@paddle/paddle-js', () => ({ initializePaddle: paddle.initialize }));

const user: User = {
	id: 'buyer',
	email: 'buyer@example.com',
	email_verified: true,
	username: 'buyer',
	display_name: 'Buyer',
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

/** Tells the page what Paddle's form just did, with today's amount and the open plan's price. */
function paddleSays(name: string, dueToday = 0) {
	const opened = paddle.checkout.updateCheckout.mock.lastCall ?? paddle.checkout.open.mock.lastCall;
	// SAFETY: these are the only parts of a Paddle event the page reads.
	paddle.notify({
		name,
		data: {
			currency_code: 'USD',
			items: [{ price_id: opened?.[0].items[0].priceId }],
			totals: { total: dueToday },
			recurring_totals: { total: 29, tax: 0 }
		}
	} as PaddleEventData);
}

async function openCheckout(edition?: 'cloud') {
	if (edition) {
		const tag = document.createElement('meta');
		tag.name = 'openpost-edition';
		tag.content = edition;
		document.head.append(tag);
	}
	const screen = await render(
		CheckoutPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.poll(() => paddle.checkout.open.mock.calls.length).toBe(1);
	paddleSays('checkout.loaded');
	return screen;
}

beforeEach(async () => {
	paddle.initialize.mockImplementation(async (options: InitializePaddleOptions) => {
		paddle.notify = options.eventCallback ?? paddle.notify;
		return { Checkout: paddle.checkout };
	});
	await auth.setUser(user);
	// SAFETY: checkout reads only these fields of the workspace.
	vi.spyOn(workspaceCtx, 'currentWorkspace', 'get').mockReturnValue({
		id: 'workspace',
		organization_id: 'organization',
		name: 'Studio',
		plan_required: false
	} as typeof workspaceCtx.currentWorkspace);
	vi.spyOn(client, 'POST').mockImplementation(async (_path, init) => {
		// SAFETY: the page's only POST is a checkout, whose body holds these strings.
		const { plan_id, billing_period } = (init as { body: Record<string, string> }).body;
		// SAFETY: the page reads only these fields of the answer.
		return {
			data: {
				id: 'attempt',
				workspace_id: 'workspace',
				plan_id,
				billing_period,
				provider_price_id: `${plan_id}-${billing_period}`,
				trial_ends_at: '2027-01-15T12:00:00Z',
				customer_email: user.email,
				environment: 'sandbox',
				client_token: 'token'
			},
			response: new Response()
		} as never;
	});
});

afterEach(async () => {
	cleanup();
	document.querySelector('meta[name="openpost-edition"]')?.remove();
	ui.closeFeedback();
	auth.setUser(null);
	queryClient.clear();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	await browser.viewport(1280, 800);
});

it('helps after a declined trial check, and steps aside for the next attempt', async () => {
	await browser.viewport(320, 720);
	const screen = await openCheckout('cloud');
	const notice = screen.getByText('The $0 check for your trial was declined.', { exact: false });
	const ask = screen.getByRole('button', { name: 'Message Rodrigo' });
	await expect.element(screen.getByText('14 days free.')).toBeVisible();
	await expect.element(ask).toBeVisible();

	paddleSays('checkout.payment.initiated');
	paddleSays('checkout.payment.failed');
	await expect.element(notice).toBeInViewport();
	await expect.element(screen.getByText(/PayPal, Apple Pay or Google Pay/)).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	await ask.click();
	expect(ui.isFeedbackOpen).toBe(true);

	paddleSays('checkout.payment.initiated');
	await expect.element(notice).not.toBeInTheDocument();
	await expect.element(ask).toBeVisible();

	paddleSays('checkout.payment.failed');
	await expect.element(notice).toBeVisible();
	await screen.getByRole('button', { name: /^Yearly/ }).click();
	await expect.element(notice).not.toBeInTheDocument();
});

it('offers an email address where the chat is not available', async () => {
	const screen = await openCheckout();
	paddleSays('checkout.payment.error');
	await expect.element(screen.getByText('Paddle couldn’t process your payment.')).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Email rodrigo@openpo.st' }))
		.toHaveAttribute('href', 'mailto:rodrigo@openpo.st');
});

it('does not call a real charge a trial check', async () => {
	const screen = await openCheckout();
	paddleSays('checkout.payment.failed', 29);
	await expect.element(screen.getByText(/^Your payment was declined/)).toBeVisible();
	await expect.element(screen.getByText(/check for your trial/)).not.toBeInTheDocument();
});

it('replaces the decline with a way to reload a form that broke', async () => {
	const screen = await openCheckout();
	paddleSays('checkout.payment.failed');
	await expect.element(screen.getByText(/check for your trial/)).toBeVisible();
	paddleSays('checkout.error');
	await expect.element(screen.getByRole('alert')).toHaveTextContent('could not load');
	await expect.element(screen.getByText(/check for your trial/)).not.toBeInTheDocument();
	await expect.element(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
	await expect.element(screen.getByRole('link', { name: 'Email rodrigo@openpo.st' })).toBeVisible();
});

it('does not ask a self-hosted server to take a payment', async () => {
	const get = vi.spyOn(client, 'GET');
	const started = route.url;
	route.url = new URL('http://localhost/checkout?_ptxn=txn_01examplepayment');
	try {
		await render(
			CheckoutPage,
			{},
			{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
		);
		await expect.poll(() => vi.mocked(goto).mock.calls.length).toBe(1);
		expect(get).not.toHaveBeenCalled();
		expect(paddle.initialize).not.toHaveBeenCalled();
	} finally {
		route.url = started;
	}
});
