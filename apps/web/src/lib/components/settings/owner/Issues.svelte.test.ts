import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import Issues from './Issues.svelte';
import '../../../../routes/layout.css';

const issue = {
	id: 'issue-1',
	title: 'A database upgrade blocked startup',
	source: 'diagnostic',
	priority: 'high',
	priority_reason: 'blocked',
	state: 'open',
	impact: 12,
	occurrences: 624,
	category: 'startup_failed',
	summary: 'backend db_migrate',
	version: '10.0.0-rc.2+postgresql-migration-rehearsal',
	first_seen: '2026-07-14T12:15:00Z',
	last_seen: '2026-07-15T12:15:00Z'
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
});

function mount(feedback: boolean, userId?: string, manual = false) {
	const get = vi.fn().mockImplementation(async (path: string) => ({
		response: new Response(),
		data: path.endsWith('/{id}')
			? { issue: { ...issue, priority_override: manual }, versions: [], notes: [] }
			: { issues: feedback ? [] : [issue], more: false }
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	render(
		Issues,
		{ feedback, userId, onCustomer: vi.fn() },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	return get;
}

it('keeps installation impact separate from repeats and only submits changed triage fields', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '20px';
	document.documentElement.dir = 'rtl';
	const patch = vi.fn().mockResolvedValue({ response: new Response(), data: { id: issue.id } });
	vi.spyOn(client, 'PATCH').mockImplementation(patch);
	mount(false);
	await page.getByRole('button', { name: /A database upgrade/ }).click();
	const panel = page.getByRole('dialog');
	await expect.element(panel.getByText('624', { exact: true })).toBeVisible();
	await expect.element(panel.getByText('12', { exact: true })).toBeVisible();
	await expect
		.element(panel.getByText('A core workflow may be blocked', { exact: false }))
		.toBeVisible();
	const dialog = panel.element();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
		document.documentElement.clientWidth
	);
	expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
	await panel.getByRole('textbox', { name: 'Private note' }).fill('Fixed in the next patch');
	await panel.getByRole('button', { name: 'Save', exact: true }).click();
	await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
	expect(patch.mock.calls[0][1].params.path.id).toBe(issue.id);
	expect(JSON.parse(JSON.stringify(patch.mock.calls[0][1].body))).toEqual({
		note: 'Fixed in the next patch'
	});
});

it('links feedback logged from a chat to its customer and preserves the draft after failure', async () => {
	await page.viewport(390, 844);
	const post = vi
		.fn()
		.mockResolvedValueOnce({
			response: new Response(null, { status: 503 }),
			error: {}
		})
		.mockResolvedValue({
			response: new Response(),
			data: { id: 'feedback-1' }
		});
	vi.spyOn(client, 'POST').mockImplementation(post);
	const get = mount(true, 'customer');
	const panel = page.getByRole('dialog');
	await panel.getByRole('textbox', { name: /Feedback title/ }).fill('Bulk scheduling');
	await panel.getByRole('button', { name: 'Log feedback' }).click();
	await expect.element(panel.getByRole('alert')).toBeVisible();
	await expect
		.element(panel.getByRole('textbox', { name: /Feedback title/ }))
		.toHaveValue('Bulk scheduling');
	await panel.getByRole('button', { name: 'Log feedback' }).click();
	await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
	expect(get.mock.calls[0][1].params.query).toMatchObject({
		feedback: true,
		user_id: 'customer'
	});
	expect(post.mock.calls[1][1].body.priority).toBeUndefined();
	expect(post.mock.calls[1][1].body).toMatchObject({
		title: 'Bulk scheduling',
		feedback: true,
		user_id: 'customer'
	});
});

it('filters the synced queue by source and clears the filter without a manual import', async () => {
	await page.viewport(390, 844);
	const get = mount(false);
	const post = vi.spyOn(client, 'POST');
	await expect.element(page.getByRole('button', { name: /A database upgrade/ })).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
		document.documentElement.clientWidth
	);
	await page.getByRole('button', { name: 'Source' }).click();
	await expect.element(page.getByRole('option', { name: 'GitHub' })).toBeVisible();
	await page.getByRole('option', { name: 'GitHub' }).click();
	await vi.waitFor(() => expect(get.mock.calls.at(-1)?.[1].params.query.source).toBe('github'));
	await page.getByRole('button', { name: 'Clear filters' }).click();
	await vi.waitFor(() => expect(get.mock.calls.at(-1)?.[1].params.query.source).toBeUndefined());
	expect(post).not.toHaveBeenCalled();
});

it('allows a previously overridden issue to resume automatic triage', async () => {
	await page.viewport(840, 800);
	const patch = vi.fn().mockResolvedValue({ response: new Response(), data: { id: issue.id } });
	vi.spyOn(client, 'PATCH').mockImplementation(patch);
	mount(false, undefined, true);
	await page.getByRole('button', { name: /A database upgrade/ }).click();
	const panel = page.getByRole('dialog');
	await expect.element(panel.getByText('Priority set by you')).toBeVisible();
	await panel.getByLabelText('Priority', { exact: true }).click();
	await page.getByRole('option', { name: 'Automatic' }).click();
	await panel.getByRole('button', { name: 'Save', exact: true }).click();
	await vi.waitFor(() => expect(patch.mock.calls[0]?.[1].body.priority).toBe('automatic'));
});

it('labels an unverified issue and counts the networks behind it', async () => {
	await page.viewport(390, 844);
	const get = mount(false);
	get.mockImplementation(async () => ({
		response: new Response(),
		data: { issues: [{ ...issue, source: 'unverified', impact: 3 }], more: false }
	}));
	await queryClient.resetQueries();
	const row = page.getByRole('button', { name: /A database upgrade/ });
	await expect.element(row.getByText('Unverified')).toBeVisible();
	await expect.element(row.getByText('Networks 3')).toBeVisible();
});
