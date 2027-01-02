import { QueryClientProvider } from '@tanstack/svelte-query';
import { openPostQueryKeys, voiceProfileQueryKeys } from '@openpost/query-catalog';
import { Toaster } from '@openpost/ui/components/sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import type { PublicationBuild } from '#lib/post-builder/client.ts';
import { ideate } from '#lib/post-builder/ideate.svelte.ts';
import { queryClient } from '#lib/query/client.ts';
import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { dismissToast } from '#lib/toast.ts';
import BackgroundHint from './background-hint.svelte';
import IdeateHost from './ideate-host.svelte';
import '../../../routes/layout.css';

// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({
	page: { url: new URL('https://app.example/publications') }
}));

const workspaceId = 'studio';
const media = { treatment: 'none', role: 'none', brief: '' };
const direction = {
	thesis: '',
	outcome: '',
	audience: '',
	angle: '',
	route: '',
	media
};
const post = (id: string, body: string) => ({
	id,
	label: id,
	canonical_text: body,
	direction,
	destinations: [
		{
			account_id: 'account',
			platform: 'x',
			objective: '',
			archetype: '',
			output_profile: 'x.post',
			preview: body,
			segments: [{ body }],
			media
		}
	]
});
const written: PublicationBuild = {
	id: 'build',
	workspace_id: workspaceId,
	state: 'ready',
	phase: 'ready',
	revision: 2,
	created_at: '2026-12-23T10:00:00Z',
	updated_at: '2026-12-23T10:01:00Z',
	input: {
		idea: 'The kiln is open',
		destinations: [{ account_id: 'account' }],
		option_count: 4
	},
	result: {
		canonical_text: '',
		direction,
		destinations: [],
		options: [post('one', 'Kiln day')]
	}
};
const writing: PublicationBuild = {
	...written,
	state: 'building',
	phase: 'drafting',
	result: undefined
};
const failed: PublicationBuild = {
	...writing,
	state: 'failed',
	phase: 'failed',
	error_message: 'It stopped.'
};

let build: PublicationBuild;
let requests: string[];
let sent: unknown[];
const pill = (name: string | RegExp) => page.getByRole('button', { name });
const dialog = page.getByRole('dialog');

beforeEach(async () => {
	sessionStorage.clear();
	requests = [];
	sent = [];
	// SAFETY: The builder reads only the fields listed here.
	workspaceCtx.currentWorkspace = {
		id: workspaceId,
		name: 'Studio',
		can_edit: true
	} as Workspace;
	queryClient.setQueryData(openPostQueryKeys.accounts(workspaceId), []);
	queryClient.setQueryData(voiceProfileQueryKeys.list(workspaceId), []);
	queryClient.setQueryData(publicationBuilderConfigQuery().queryKey, {
		available: true
	});
	vi.spyOn(notificationInbox, 'readAIWork').mockResolvedValue();
	// SAFETY: Only the build read uses its answer; the other reads are cached above.
	vi.spyOn(client, 'GET').mockImplementation((async (path: string) => ({
		data: path === '/publication-builds/{id}' ? build : {},
		response: new Response()
	})) as never);
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		if (String(input).includes('/media/metadata')) return Response.json({ media: [] });
		if (typeof init?.body === 'string') sent.push(JSON.parse(init.body));
		requests.push(String(input));
		build = writing;
		return Response.json(build);
	});
	await render(Toaster);
	await render(
		IdeateHost,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
});

afterEach(() => {
	dismissToast();
	cleanup();
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

function open(state: PublicationBuild, apply?: () => Promise<void>) {
	build = state;
	ideate.show({
		workspaceId,
		contextKey: 'composer:post',
		buildId: 'build',
		apply
	});
}

it('has nothing to come back to once a post was picked, also after a reload', async () => {
	const apply = vi.fn(async () => undefined);
	open(written, apply);
	await page.getByRole('button', { name: 'Use this post' }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(apply).toHaveBeenCalledOnce();
	await expect.element(pill('Your posts are ready')).not.toBeInTheDocument();
	expect(Object.keys(sessionStorage).filter((key) => key.includes('ideate:last'))).toEqual([]);
});

it('keeps writing when closed, then says so and leads back to the posts', async () => {
	open(writing);
	await expect.element(dialog.getByText('Writing your posts and visuals…')).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(pill('Write with AI · Creating your posts…')).toBeVisible();
	build = written;
	await expect.element(page.getByText('See posts')).toBeVisible();
	await expect.element(pill('Your posts are ready')).toBeVisible();
	expect(requests).toEqual([]);
	expect(notificationInbox.readAIWork).not.toHaveBeenCalled();
	await page.getByRole('button', { name: 'See posts' }).click();
	await expect.element(page.getByRole('button', { name: 'Use this post' })).toBeVisible();
	await vi.waitFor(() =>
		expect(notificationInbox.readAIWork).toHaveBeenCalledWith(workspaceId, 'build')
	);
});

it('stays quiet and reads the notification when the posts arrive on screen', async () => {
	open(writing);
	await expect.element(dialog.getByText('Writing your posts and visuals…')).toBeVisible();
	build = written;
	await expect.element(page.getByRole('button', { name: 'Use this post' })).toBeVisible();
	await vi.waitFor(() => expect(notificationInbox.readAIWork).toHaveBeenCalledOnce());
	expect(document.querySelector('[data-sonner-toast]')).toBeNull();
});

it('offers another try when the writing failed out of sight', async () => {
	open(writing);
	await expect.element(dialog.getByText('Writing your posts and visuals…')).toBeVisible();
	await userEvent.keyboard('{Escape}');
	build = failed;
	await expect.element(pill('Your posts could not be written')).toBeVisible();
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect.element(pill('Write with AI · Creating your posts…')).toBeVisible();
	expect(requests).toEqual(['/api/v1/publication-builds/build/retry']);
});

it('keeps internal failures out of a series and clears the error on a successful retry', async () => {
	const concept = {
		id: 'one',
		title: 'The kiln',
		revision: 1,
		brief: 'Opening day',
		evidence: '',
		source_refs: []
	};
	const series = { ...written, result: { ...written.result!, options: [], series: [concept] } };
	open(series);
	const generate = dialog.getByRole('button', { name: 'Generate selected posts' });
	vi.spyOn(console, 'error').mockImplementationOnce(() => {});
	const post = vi
		.spyOn(client, 'POST')
		.mockRejectedValueOnce(new Error('Internal transport failure'))
		.mockResolvedValue({ data: series, response: new Response() });
	await generate.click();
	const alert = dialog.getByRole('alert');
	await expect.element(alert).toBeVisible();
	expect(alert.element().textContent).not.toContain('Internal transport failure');
	await generate.click();
	expect(post).toHaveBeenCalledTimes(2);
	await expect.element(alert).not.toBeInTheDocument();
});

it('sends one cancellation and keeps watching the build if cancellation fails', async () => {
	const pending = Promise.withResolvers<Response>();
	const cancel = vi.mocked(window.fetch).mockReturnValue(pending.promise);
	open(writing);
	const stop = dialog.getByRole('button', { name: 'Cancel' });
	await stop.click();
	stop.element().dispatchEvent(new MouseEvent('click', { bubbles: true }));
	expect(cancel).toHaveBeenCalledOnce();
	expect(cancel.mock.calls[0][0]).toBe('/api/v1/publication-builds/build/cancel');
	build = written;
	vi.spyOn(console, 'error').mockImplementationOnce(() => {});
	pending.resolve(Response.json({ detail: 'Internal failure' }, { status: 500 }));
	await expect.element(dialog.getByRole('alert')).toBeVisible();
	await expect.element(dialog.getByRole('button', { name: 'Use this post' })).toBeVisible();
	await expect.element(dialog.getByRole('alert')).not.toBeInTheDocument();
});

it('says the work goes on alone only once it is slow', async () => {
	vi.useFakeTimers();
	try {
		await render(BackgroundHint);
		const hint = page.getByText("You can close this. We'll tell you when it's ready.");
		vi.advanceTimersByTime(7_900);
		expect(hint.query()).toBeNull();
		vi.advanceTimersByTime(200);
		vi.useRealTimers();
		await expect.element(hint).toBeVisible();
	} finally {
		vi.useRealTimers();
	}
});

it('retries with the edited sources when the author removes an unreadable file', async () => {
	open({
		...failed,
		error_message: 'The file is missing. Remove it and try again.',
		assets: [{ media_id: 'photo.jpg', role: 'context', may_publish: false }]
	});
	await expect.element(dialog.getByRole('button', { name: 'Remove photo.jpg' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Remove photo.jpg' }).click();
	await dialog.getByRole('button', { name: 'Try again' }).click();
	await vi.waitFor(() => expect(requests).toEqual(['/api/v1/publication-builds']));
	expect(sent).toEqual([
		expect.objectContaining({ idea: 'The kiln is open', account_ids: ['account'], assets: [] })
	]);
});
