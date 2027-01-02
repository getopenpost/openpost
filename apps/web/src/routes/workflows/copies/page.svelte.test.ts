import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { page, userEvent, type Locator } from 'vitest/browser';
import { QueryClientProvider } from '@tanstack/svelte-query';
import type {
	CrosspostItem,
	CrosspostRule,
	CrosspostSettings,
	SocialAccount
} from '@openpost/query-catalog';
import { page as route } from '$app/state';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import Copies from './+page.svelte';
import '../../layout.css';

const goto = vi.hoisted(() => vi.fn(async (_address: string) => {}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto, beforeNavigate: vi.fn(), afterNavigate: vi.fn() }));

const account = (id: string, platform: string, username: string): SocialAccount => ({
	id,
	slug: id,
	platform,
	account_id: id,
	account_username: username,
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	thread_replies_supported: true,
	messaging_supported: false,
	messages_enabled: false,
	grant_destination_count: 1,
	shared_grant: false
});
const accounts = [
	account('bluesky', 'bluesky', 'ana.example'),
	account('linkedin', 'linkedin', 'Ana Reis'),
	account('mastodon', 'mastodon', 'ana')
];
const rule: CrosspostRule = {
	id: 'rule-1',
	workspace_id: 'ws',
	origin_account_id: 'bluesky',
	destination_account_ids: ['linkedin'],
	enabled: true,
	ask_first: false,
	delay_minutes: 10,
	state: 'watching',
	revision: 3,
	created_at: '2026-12-01T10:00:00Z',
	updated_at: '2026-12-01T10:00:00Z'
};

let settings: CrosspostSettings;
let items: CrosspostItem[];
/** Holds back the rules until it settles. */
let rulesReady: Promise<void>;
const answer = <T>(data: T) => ({ data, response: new Response() });
const refusal = (status: number, detail: string) => ({
	error: { status, detail },
	response: new Response(null, { status })
});

beforeEach(() => {
	settings = {
		rules: [],
		origins: [
			{
				account_id: 'bluesky',
				available: true,
				metered: false,
				review_required: false,
				typical: 'minutes'
			},
			{
				account_id: 'linkedin',
				available: false,
				metered: false,
				review_required: false,
				unavailable: 'LinkedIn does not let apps read personal posts.'
			},
			{
				account_id: 'mastodon',
				available: true,
				metered: false,
				review_required: false,
				typical: 'minutes'
			}
		]
	};
	items = [];
	rulesReady = Promise.resolve();
	goto.mockClear();
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn(async (path: string) => {
			if (path === '/accounts') return answer(accounts);
			if (path === '/crosspost-items') return answer({ items: structuredClone(items) });
			if (path !== '/crosspost-rules') return refusal(404, 'Not found');
			await rulesReady;
			return answer(structuredClone(settings));
		})
	);
});
afterEach(async () => {
	await cleanup();
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

function focus(control: Locator) {
	const element = control.element();
	if (element instanceof HTMLElement) element.focus();
}

async function open(role: 'admin' | 'viewer' = 'admin', address = '/workflows/copies') {
	await page.viewport(390, 844);
	vi.spyOn(route, 'url', 'get').mockReturnValue(new URL(address, 'https://example.com'));
	// SAFETY: the page reads only the current workspace's id and what its member may do.
	workspaceCtx.currentWorkspace = { id: 'ws', role, can_edit: role === 'admin' } as Workspace;
	// The shell puts every page in its main element, where focus goes when its own place is gone.
	const main = document.body.appendChild(document.createElement('main'));
	onTestFinished(() => main.remove());
	return render(
		Copies,
		{ target: main },
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: queryClient },
			baseElement: document.body
		}
	);
}

it('starts copying after choosing one account to copy from and one to copy to', async () => {
	const post = vi.spyOn(client, 'POST').mockImplementation(
		vi.fn(async () => {
			settings.rules = [{ ...rule, id: 'new', delay_minutes: 0, revision: 1 }];
			return answer(settings.rules[0]);
		})
	);
	const screen = await open();
	await screen.getByRole('button', { name: 'Choose accounts' }).click();
	const form = screen.getByRole('dialog');

	// Nothing is chosen for anyone, and saving says what is missing.
	await form.getByRole('button', { name: 'Start copying' }).click();
	await expect.element(form.getByText('Choose an account').first()).toBeVisible();
	expect(post).not.toHaveBeenCalled();

	await form.getByLabelText('From').click();
	await screen.getByRole('option', { name: /ana\.example/ }).click();
	await expect
		.element(form.getByRole('checkbox', { name: /ana\.example/ }))
		.not.toBeInTheDocument();
	expect(form.getByRole('checkbox', { checked: true }).elements()).toHaveLength(0);
	await form.getByRole('checkbox', { name: 'Ana Reis' }).click();
	await expect
		.element(form.getByText(/New posts on .*ana\.example.* go to LinkedIn\./))
		.toBeVisible();
	await form.getByRole('button', { name: 'Start copying' }).click();

	await expect.element(form).not.toBeInTheDocument();
	await expect.element(screen.getByRole('heading', { name: /ana\.example/ })).toBeVisible();
	expect(post).toHaveBeenCalledExactlyOnceWith('/crosspost-rules', {
		body: {
			workspace_id: 'ws',
			origin_account_id: 'bluesky',
			destination_account_ids: ['linkedin'],
			enabled: true,
			ask_first: false,
			delay_minutes: 0,
			only_tag: '',
			skip_phrase: ''
		}
	});
});

it('keeps an account that cannot be read in the list and says why', async () => {
	const screen = await open();
	await screen.getByRole('button', { name: 'Choose accounts' }).click();
	await screen.getByRole('dialog').getByLabelText('From').click();
	const option = screen.getByRole('option', { name: /Ana Reis/ });
	await expect.element(option).toHaveAttribute('aria-disabled', 'true');
	await expect
		.element(screen.getByText('LinkedIn does not let apps read personal posts.'))
		.toBeVisible();
});

it('says what a network does not tell, and only asks where that matters', async () => {
	settings.origins = [
		{
			account_id: 'bluesky',
			available: true,
			metered: false,
			review_required: false,
			note: 'Nobody can tell who sees these.'
		},
		{
			account_id: 'mastodon',
			available: true,
			metered: false,
			review_required: true,
			note: 'Check each copy first.'
		}
	];
	const post = vi.spyOn(client, 'POST').mockImplementation(vi.fn(async () => answer(rule)));
	const screen = await open();
	await page.viewport(320, 700);
	await screen.getByRole('button', { name: 'Choose accounts' }).click();
	const form = screen.getByRole('dialog');
	const automatic = form.getByRole('button', { name: 'Post automatically' });
	const ask = form.getByRole('button', { name: 'Ask me first' });
	const pressed = (control: Locator, value: boolean) =>
		expect.element(control).toHaveAttribute('aria-pressed', String(value));

	await form.getByLabelText('From').click();
	await screen.getByRole('option', { name: /ana\.example/ }).click();
	await expect.element(form.getByText('Nobody can tell who sees these.')).toBeVisible();
	await pressed(automatic, true);
	await ask.click();
	await expect.element(form.getByText('Nobody can tell who sees these.')).not.toBeInTheDocument();
	await automatic.click();
	await expect.element(form.getByText('Nobody can tell who sees these.')).toBeVisible();

	await form.getByLabelText('From').click();
	await screen.getByRole('option', { name: /Mastodon/ }).click();
	await expect.element(automatic).toBeDisabled();
	await pressed(ask, true);
	await expect.element(form.getByText('Check each copy first.')).toBeVisible();
	await form.getByRole('checkbox', { name: 'Ana Reis' }).click();
	await expect.element(form.getByText(/become drafts for LinkedIn/)).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await form.getByRole('button', { name: 'Start copying' }).click();
	await vi.waitFor(() =>
		expect(post).toHaveBeenCalledExactlyOnceWith('/crosspost-rules', {
			body: expect.objectContaining({ origin_account_id: 'mastodon', ask_first: true })
		})
	);
});

it('keeps what was typed when someone else changed the rule first', async () => {
	settings.rules = [rule];
	const put = vi.spyOn(client, 'PUT').mockImplementationOnce(
		vi.fn(async () => {
			settings.rules = [
				{ ...rule, destination_account_ids: ['linkedin', 'mastodon'], enabled: false, revision: 4 }
			];
			return refusal(409, 'Someone changed this rule. Reload it and try again.');
		})
	);
	const screen = await open('admin', '/workflows/copies?rule=rule-1');
	const form = screen.getByRole('dialog');
	await form.getByText('More options').click();
	await form.getByLabelText('Only posts with this hashtag').fill('#launch');
	await form.getByRole('button', { name: 'Save' }).click();

	await expect
		.element(form.getByText('Someone changed this rule. Reload it and try again.'))
		.toBeVisible();
	await expect.element(form.getByText(/your changes are kept/)).toBeVisible();
	await expect.element(form.getByLabelText('Only posts with this hashtag')).toHaveValue('#launch');

	put.mockImplementationOnce(vi.fn(async () => answer({ ...settings.rules[0], revision: 5 })));
	await form.getByRole('button', { name: 'Save' }).click();
	await expect.element(form).not.toBeInTheDocument();
	expect(put).toHaveBeenLastCalledWith('/crosspost-rules/{rule_id}', {
		params: { path: { rule_id: 'rule-1' } },
		body: {
			workspace_id: 'ws',
			expected_revision: 4,
			origin_account_id: 'bluesky',
			destination_account_ids: ['linkedin', 'mastodon'],
			enabled: false,
			ask_first: false,
			delay_minutes: 10,
			only_tag: 'launch',
			skip_phrase: ''
		}
	});
});

it('shows what became of a post on each account and opens a draft for the rest', async () => {
	settings.rules = [rule];
	items = [
		{
			id: 'item-1',
			rule_id: rule.id,
			origin_account_id: 'bluesky',
			text: 'The kiln is open.',
			source_url: 'https://bsky.app/profile/ana.example/post/1',
			posted_at: '2026-12-01T10:00:00Z',
			parts: 1,
			state: 'partly',
			destinations: [
				{ account_id: 'mastodon', state: 'copied', url: 'https://social.example/@ana/2' },
				{ account_id: 'linkedin', state: 'skipped', reason: 'LinkedIn takes up to 9 pictures.' }
			]
		}
	];
	const post = vi
		.spyOn(client, 'POST')
		.mockImplementation(vi.fn(async () => answer({ publication_id: 'draft-1' })));
	const screen = await open();
	await expect.element(screen.getByText('The kiln is open.')).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: /ana\.example/ }))
		.toHaveAttribute('href', 'https://bsky.app/profile/ana.example/post/1');
	await expect
		.element(screen.getByRole('link', { name: 'Copied' }))
		.toHaveAttribute('href', 'https://social.example/@ana/2');
	await expect.element(screen.getByText('LinkedIn takes up to 9 pictures.')).toBeVisible();

	await screen.getByRole('button', { name: 'Make a draft' }).click();
	await vi.waitFor(() => expect(goto).toHaveBeenLastCalledWith('/publications/draft-1'));
	expect(post).toHaveBeenCalledExactlyOnceWith('/crosspost-items/{item_id}/draft', {
		params: { path: { item_id: 'item-1' }, query: { workspace_id: 'ws' } }
	});
});

it('opens when the accounts arrive before the rules', async () => {
	settings.rules = [rule];
	const late = Promise.withResolvers<void>();
	rulesReady = late.promise;
	const screen = await open();
	await vi.waitFor(() =>
		expect(
			queryClient
				.getQueryCache()
				.getAll()
				.filter(({ state }) => state.data)
		).toHaveLength(1)
	);
	late.resolve();
	await expect.element(screen.getByText('Watching for new posts')).toBeVisible();
});

it('lets someone without workspace administration look but not change', async () => {
	settings.rules = [rule];
	items = [
		{
			id: 'item-1',
			rule_id: rule.id,
			origin_account_id: 'bluesky',
			text: 'Which one next?',
			posted_at: '2026-12-01T10:00:00Z',
			parts: 1,
			state: 'skipped',
			reason: 'Polls are not copied.',
			destinations: []
		}
	];
	const screen = await open('viewer', '/workflows/copies?rule=rule-1');
	await expect.element(screen.getByText('Watching for new posts')).toBeVisible();
	await expect.element(screen.getByText('Not copied. Polls are not copied.')).toBeVisible();
	expect(screen.getByRole('switch').elements()).toHaveLength(0);
	expect(screen.getByRole('button').elements()).toHaveLength(0);
	expect(screen.getByRole('dialog').elements()).toHaveLength(0);
});

it('gives keyboard focus a place after closing the form and after deleting', async () => {
	settings.rules = [rule];
	vi.spyOn(client, 'DELETE').mockImplementation(
		vi.fn(async () => {
			settings.rules = [];
			return answer(undefined);
		})
	);
	const screen = await open();
	const add = screen.getByRole('button', { name: 'Copy another account' });
	await expect.element(add).toBeVisible();
	focus(add);
	await userEvent.keyboard('{Enter}');
	await expect.element(screen.getByRole('dialog')).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
	await expect.element(add).toHaveFocus();

	focus(screen.getByRole('button', { name: /Actions for/ }));
	await userEvent.keyboard('{Enter}');
	await screen.getByRole('menuitem', { name: 'Delete' }).click();
	await screen.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect.element(screen.getByText('Nothing is copied yet')).toBeVisible();
	await expect
		.element(screen.getByRole('heading', { level: 1, name: 'Copy new posts' }))
		.toHaveFocus();
});
