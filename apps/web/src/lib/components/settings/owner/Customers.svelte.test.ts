import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { queryClient } from '#lib/query/client.ts';
import { m } from '#lib/paraglide/messages.js';
import Customers from './Customers.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
	document.documentElement.classList.remove('dark');
});

const person = {
	id: 'ana',
	name: 'Aleksandra Wiśniewska-Kowalczyk',
	email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
	joined: '2026-10-17T01:00:00Z',
	test: false,
	admin: false
};

const membership: components['schemas']['OwnerOrganization'] = {
	id: 'shared',
	name: 'Invited team',
	user_id: 'other',
	role: 'admin',
	provider: 'paddle',
	status: 'past_due',
	plan: 'founder',
	accounts: 5,
	published: 26,
	failed: 0,
	grant_until: null,
	grant_plan: '',
	last_failure: '',
	canceling: false,
	period_end: null,
	test: false
};

const wrapper = {
	wrapper: QueryClientProvider,
	wrapperProps: { client: queryClient }
};
const button = (name: string) => page.getByRole('button', { name, exact: true });

async function confirm(name: string) {
	const dialog = page.getByRole('dialog');
	const submit = dialog.getByRole('button', { name, exact: true });
	await expect.element(submit).toBeDisabled();
	await dialog.getByRole('textbox', { name: m.owner_admin_reason() }).fill('  Support request  ');
	await submit.click();
}

it('labels only the person, reflects the reporting exclusion, and lets the owner undo it', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '24px';
	document.documentElement.dir = 'rtl';
	document.documentElement.classList.add('dark');
	let test = false;
	const get = vi.fn().mockImplementation(async (path: string) => ({
		response: new Response(),
		data: path.endsWith('/customers')
			? { people: [{ ...person, test }], more: false }
			: { person: { ...person, test }, organizations: [membership] }
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	const post = vi.fn().mockImplementation(async (_path: string, { body }) => {
		test = body.action === 'mark_test';
		return { response: new Response(null, { status: 204 }) };
	});
	vi.spyOn(client, 'POST').mockImplementation(post);
	const { container } = render(Customers, { onMessage: vi.fn(), onFeedback: vi.fn() }, wrapper);
	container.style.padding = '16px';
	await button(person.name + ' ' + person.email).click();
	await expect.element(button(m.owner_customers())).toHaveFocus();
	await button(m.owner_customer_mark_test()).click();
	await expect.element(page.getByText(m.owner_customer_test_hint())).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await confirm(m.owner_customer_mark_test());
	await expect.element(page.getByText(m.owner_active_test(), { exact: true })).toBeVisible();
	expect(post).toHaveBeenCalledWith('/admin/owner/customers/{user_id}/actions', {
		params: { path: { user_id: 'ana' } },
		body: { action: 'mark_test', reason: 'Support request' }
	});
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await button(m.owner_customer_mark_real()).click();
	await confirm(m.owner_customer_mark_real());
	await expect.element(button(m.owner_customer_mark_test())).toBeVisible();
	await button(m.owner_customers()).click();
	await expect.element(button(person.name + ' ' + person.email)).toHaveFocus();
	expect(post.mock.calls[1][1].body).toEqual({
		action: 'mark_real',
		reason: 'Support request'
	});
});

it('limits payment and access actions to the selected owned organization and checks for changes before writing', async () => {
	await page.viewport(1000, 800);
	const owned = { ...membership, role: 'owner', user_id: 'ana' };
	const first = {
		...owned,
		id: 'first',
		name: 'First',
		provider: '',
		status: 'none',
		plan: ''
	};
	const second = {
		...owned,
		id: 'second',
		name: 'Second'
	};
	const get = vi.fn().mockImplementation(async () => ({
		response: new Response(),
		data: { person, organizations: [membership, first, { ...second }] }
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	const post = vi.fn().mockImplementation(async (_path: string, { body }) => {
		second.grant_until = body.action === 'grant' ? '2030-01-02T03:04:05Z' : null;
		second.grant_plan = body.plan ?? '';
		return { response: new Response(null, { status: 204 }) };
	});
	vi.spyOn(client, 'POST').mockImplementation(post);
	const onMessage = vi.fn();
	render(Customers, { userId: person.id, onMessage, onFeedback: vi.fn() }, wrapper);
	await button(m.owner_customer_reminder()).click();
	expect(onMessage).toHaveBeenCalledWith('ana', m.owner_message_failed({ organization: 'Second' }));
	expect(button(m.owner_billing_subscription()).elements()).toHaveLength(1);
	expect(button(m.owner_customer_grant()).elements()).toHaveLength(2);
	const grant = page
		.getByRole('region', { name: 'Second' })
		.getByRole('button', { name: m.owner_customer_grant() });
	await grant.click();
	second.status = 'canceled';
	await confirm(m.owner_customer_grant());
	await expect.element(page.getByText(m.owner_customer_stale())).toBeVisible();
	expect(post).not.toHaveBeenCalled();
	await button(m.common_close()).click();
	await grant.click();
	await page.getByRole('combobox', { name: m.common_plan() }).selectOptions('agency');
	await confirm(m.owner_customer_grant());
	await expect.poll(() => post.mock.calls.length).toBe(1);
	expect(post.mock.calls[0][1]).toEqual({
		params: { path: { user_id: 'ana' } },
		body: {
			action: 'grant',
			reason: 'Support request',
			organization_id: 'second',
			plan: 'agency'
		}
	});
	await button(m.owner_customer_clear()).click();
	await confirm(m.owner_customer_clear());
	await expect.poll(() => post.mock.calls.length).toBe(2);
	expect(post.mock.calls[1][1].body).toEqual({
		action: 'clear_grant',
		reason: 'Support request',
		organization_id: 'second'
	});
	await button(m.owner_customer_revoke()).click();
	await expect
		.element(page.getByText(m.owner_customer_revoke_hint({ email: person.email })))
		.toBeVisible();
	await confirm(m.owner_customer_revoke());
	await expect.poll(() => post.mock.calls.length).toBe(3);
	expect(post.mock.calls[2][1]).toEqual({
		params: { path: { user_id: 'ana' } },
		body: { action: 'revoke_sessions', reason: 'Support request' }
	});
});

it('searches by organization and opens an editable coupon draft without sending', async () => {
	const get = vi.fn().mockImplementation(async (_path: string, { params }) => ({
		response: new Response(),
		data: {
			people: params.query.search === 'Northwind' ? [person] : [],
			more: false
		}
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	const post = vi.spyOn(client, 'POST').mockRejectedValue(new Error('Unexpected request'));
	const onMessage = vi.fn();
	render(
		Customers,
		{
			draft: 'Use FRIEND at checkout',
			filter: 'test',
			onMessage,
			onFeedback: vi.fn()
		},
		wrapper
	);
	await page.getByRole('searchbox').fill('Northwind');
	await button(person.name + ' ' + person.email).click();
	expect(get.mock.calls.at(-1)?.[1].params.query).toEqual({
		filter: 'test',
		search: 'Northwind',
		offset: 0
	});
	expect(onMessage).toHaveBeenCalledWith('ana', 'Use FRIEND at checkout');
	expect(post).not.toHaveBeenCalled();
});
