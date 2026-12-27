import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import Coupons from './Coupons.svelte';
import Subscription from './Subscription.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.restoreAllMocks();
	document.documentElement.style.fontSize = '';
	document.documentElement.dir = '';
	document.documentElement.classList.remove('dark');
});

const wrapper = { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } };
const prices = [
	{ id: 'pri_month', plan: 'Solo', period: 'monthly', cents: 2900 },
	{ id: 'pri_year', plan: 'Solo', period: 'annual', cents: 29000 }
];

it('reviews the exact annual offer and drafts only after Paddle confirms creation', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '20px';
	document.documentElement.dir = 'rtl';
	document.documentElement.classList.add('dark');
	const offer = {
		price: prices[1],
		code: 'BACK20',
		kind: 'percentage' as const,
		amount: 2000,
		periods: 3,
		limit: 10,
		expires_at: '2032-01-31T23:59:59Z'
	};
	const coupon = {
		offer,
		id: 'dsc_123',
		status: 'active',
		updated_at: '2026-12-27T00:00:00Z',
		used: 0
	};
	const list = { environment: 'sandbox', prices, coupons: [], pending: [] };
	vi.spyOn(client, 'GET')
		.mockResolvedValueOnce({ data: list, response: new Response() })
		.mockResolvedValue({ data: { ...list, coupons: [coupon] }, response: new Response() });
	const post = vi
		.spyOn(client, 'POST')
		.mockResolvedValue({ data: { status: 'confirmed' }, response: new Response() });
	const onDraft = vi.fn();
	const { container } = render(Coupons, { create: true, onDraft }, wrapper);
	container.style.padding = '16px';
	await page.getByLabelText('Coupon code').fill('back20');
	await expect.element(page.getByText('$23.20', { exact: true })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await page.getByRole('button', { name: 'Plan and price' }).click();
	await page.getByRole('option', { name: /Annual/ }).click();
	await page.getByLabelText(/Redeem by/).fill('2032-01-31');
	await page.getByRole('button', { name: 'Review coupon' }).click();
	await expect.element(page.getByText('First 3 years')).toBeVisible();
	await expect.element(page.getByText('$232.00', { exact: true })).toBeVisible();
	const submit = page.getByRole('button', { name: 'Create coupon' });
	await expect.element(submit).toBeDisabled();
	await page.getByLabelText('Reason for the audit log').fill('Retention');
	expect(post).not.toHaveBeenCalled();
	await submit.click();
	await page.getByRole('button', { name: 'Draft a message' }).click();
	expect(post).toHaveBeenCalledTimes(1);
	expect(post).toHaveBeenCalledWith('/admin/owner/coupons', {
		body: expect.objectContaining({
			action: 'create_coupon',
			coupon: expect.objectContaining({ offer })
		})
	});
	expect(onDraft).toHaveBeenCalledWith(expect.stringContaining('BACK20'));
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});

it('discards the subscription confirmation when the selected organization changes', async () => {
	await page.viewport(390, 800);
	const sub = {
		id: 'sub_1',
		environment: 'sandbox',
		organization_id: 'one',
		organization: 'First organization',
		status: 'trialing',
		period: 'monthly',
		price_id: 'pri_month',
		plan: 'Solo',
		next_billed_at: '2032-01-01T10:00:00Z',
		period_end: '2032-01-01T10:00:00Z',
		scheduled: '',
		effective_at: '',
		amount: '2900',
		currency: 'USD',
		action: 'extend_trial',
		updated_at: '2026-12-27T00:00:00Z',
		pending: false
	};
	vi.spyOn(client, 'GET')
		.mockResolvedValueOnce({ data: sub, response: new Response() })
		.mockResolvedValue({
			data: {
				...sub,
				id: 'sub_2',
				organization_id: 'two',
				organization: 'Second organization',
				action: 'cancel',
				status: 'active'
			},
			response: new Response()
		});
	const post = vi.spyOn(client, 'POST');
	const onChanged = vi.fn();
	const { rerender } = render(Subscription, { organizationId: 'one', onChanged }, wrapper);
	await page.getByRole('button', { name: 'Extend trial' }).click();
	await page.getByLabelText('Reason for the audit log').fill('First customer only');
	await expect.element(page.getByText(/New first charge on/)).toBeVisible();
	await rerender({ organizationId: 'two', onChanged });
	await expect.element(page.getByRole('button', { name: 'Cancel at term end' })).toBeVisible();
	await expect.element(page.getByLabelText('Reason for the audit log')).not.toBeInTheDocument();
	expect(post).not.toHaveBeenCalled();
});
