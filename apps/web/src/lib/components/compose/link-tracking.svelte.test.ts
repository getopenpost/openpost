import { afterEach, beforeEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import LinkTrackingFixture from './link-tracking.fixture.svelte';
import type { TrackedLink, TrackedLinkInput } from '#lib/query/tracked-links.ts';
import type { LinkTrackingAPI } from './link-tracking.svelte';
import type { PostItem } from './draft-utils';

const URL_A = 'https://studio.example/launch?private=1';

interface Harness {
	api: LinkTrackingAPI;
	requests: { links: TrackedLinkInput[]; requestId: string }[];
	release: () => void;
	fail: boolean;
}

function harness(options: { hold?: boolean; domain?: string } = {}): Harness {
	let open = () => {};
	const gate = options.hold ? new Promise<void>((resolve) => (open = resolve)) : Promise.resolve();
	let sequence = 0;
	const state: Harness = {
		requests: [],
		release: () => open(),
		fail: false,
		api: {
			getLibrary: async () => ({
				links: [],
				domains: [],
				default_domain: options.domain ?? 'go.studio.example',
				can_administer: true,
				total: 0,
				used: 0,
				limit: 0,
				domain_limit: 10,
				cname: ''
			}),
			createLinks: async (_workspace, links, requestId) => {
				state.requests.push({ links, requestId });
				await gate;
				if (state.fail) throw new Error('offline');
				return links.map((input): TrackedLink => {
					sequence += 1;
					return {
						id: `link-${sequence}`,
						domain: input.domain ?? '',
						slug: `s${sequence}`,
						destination: input.destination,
						short_url: `https://go.studio.example/s${sequence}`,
						title: '',
						campaign: '',
						status: 'active',
						created_at: '',
						tags: [],
						revision: 1,
						clicks: 0,
						locked: false
					};
				});
			}
		}
	};
	return state;
}

let posts: PostItem[] = [];
const show = (state: Harness, accountIds = ['one', 'two']) =>
	render(LinkTrackingFixture, {
		api: state.api,
		accountIds,
		onposts: (value: PostItem[]) => (posts = value)
	});

async function paste(text: string) {
	const editor = page.getByRole('textbox', { name: 'Post text' });
	await editor.click();
	const data = new DataTransfer();
	data.setData('text/plain', text);
	editor
		.element()
		.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
}

beforeEach(() => {
	localStorage.clear();
	posts = [];
});
afterEach(() => localStorage.clear());

it('offers tracking after a paste, creates nothing until asked, and keeps the original text', async () => {
	const state = harness();
	show(state);
	await paste(`See ${URL_A}.`);
	await expect.element(page.getByText('Track clicks with go.studio.example?')).toBeVisible();
	await expect.element(page.getByText('studio.example · 2 links, one per account')).toBeVisible();
	expect(state.requests).toHaveLength(0);

	await page.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(page.getByText('Tracking clicks')).toBeVisible();
	expect(state.requests[0].links).toEqual([
		{ destination: URL_A, domain: 'go.studio.example', origin: 'post' },
		{ destination: URL_A, domain: 'go.studio.example', origin: 'post' }
	]);
	expect(posts[0].content).toBe(`See ${URL_A}.`);
	expect(posts[0].trackedLinks).toEqual([
		expect.objectContaining({ account_id: 'one', link_id: 'link-1', start: 4, end: 43 }),
		expect.objectContaining({ account_id: 'two', link_id: 'link-2', start: 4, end: 43 })
	]);
	await expect
		.element(page.getByTestId('output-one'))
		.toHaveTextContent('See https://go.studio.example/s1.');

	await page.getByRole('button', { name: 'Undo' }).click();
	expect(posts[0].trackedLinks).toBeUndefined();
	await expect.element(page.getByTestId('output-one')).toHaveTextContent(`See ${URL_A}.`);
});

it('does not offer tracking for typed text or after the preference is off', async () => {
	const state = harness();
	show(state);
	await page.getByRole('textbox', { name: 'Post text' }).click();
	await userEvent.keyboard(`${URL_A} `);
	await page.getByTestId('composer-links').click();
	await page.getByLabelText('Ask when I paste a link').click();
	await userEvent.keyboard('{Escape}');
	await expect.element(page.getByTestId('composer-links-dialog')).not.toBeInTheDocument();
	await paste(URL_A);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(document.body.textContent).not.toContain('Track clicks with');
	expect(state.requests).toHaveLength(0);
});

it('follows text typed while the request runs', async () => {
	const state = harness({ hold: true });
	show(state, ['one']);
	await paste(URL_A);
	await page.getByRole('button', { name: 'Track', exact: true }).click();
	await page.getByRole('textbox', { name: 'Post text' }).click();
	await userEvent.keyboard('{Control>}{Home}{/Control}{Meta>}{ArrowUp}{/Meta}New ');
	const start = posts[0].content.indexOf(URL_A);
	expect(start).toBe(4);
	state.release();
	await expect.element(page.getByText('Tracking clicks')).toBeVisible();
	expect(posts[0].trackedLinks?.[0]).toMatchObject({ start: 4, end: 43 });
});

it('reviews several links, shares one link, and reuses the request after a failure', async () => {
	const state = harness();
	state.fail = true;
	show(state);
	await paste(`${URL_A} https://other.example/b`);
	await page.getByRole('button', { name: 'Review' }).click();
	const dialog = page.getByTestId('composer-links-dialog');
	await dialog.getByRole('checkbox', { name: URL_A }).click();
	await dialog.getByLabelText(/Use one link for all accounts/).click();
	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog.getByRole('alert')).toBeVisible();
	expect(posts[0].trackedLinks).toBeUndefined();

	state.fail = false;
	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(state.requests[1].links).toEqual([
		{ destination: URL_A, domain: 'go.studio.example', origin: 'post' }
	]);
	expect(state.requests[1].requestId).toBe(state.requests[0].requestId);
	expect(posts[0].trackedLinks?.map(({ account_id, link_id }) => [account_id, link_id])).toEqual([
		['one', 'link-1'],
		['two', 'link-1']
	]);
});

it('stays quiet without a domain and explains the missing setup in Links', async () => {
	const state = harness({ domain: '' });
	state.api.getLibrary = async () => ({
		links: [],
		domains: [],
		default_domain: '',
		can_administer: false,
		total: 0,
		used: 0,
		limit: 0,
		domain_limit: 10,
		cname: ''
	});
	show(state);
	await paste(URL_A);
	await page.getByTestId('composer-links').click();
	await expect
		.element(page.getByText('Ask a workspace admin to connect a link domain.'))
		.toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'Track', exact: true }))
		.not.toBeInTheDocument();
});

it('selects nothing among several URLs and remembers choices when Links reopens', async () => {
	const state = harness();
	show(state, ['one']);
	await page.getByRole('textbox', { name: 'Post text' }).click();
	await userEvent.keyboard(`${URL_A} https://other.example/b `);
	const open = () => page.getByTestId('composer-links').click();
	const dialog = page.getByTestId('composer-links-dialog');
	const first = dialog.getByRole('checkbox', { name: URL_A });
	const second = dialog.getByRole('checkbox', { name: 'https://other.example/b' });

	await open();
	await expect.element(first).not.toBeChecked();
	await expect.element(second).not.toBeChecked();
	await expect.element(dialog.getByRole('button', { name: 'Track', exact: true })).toBeDisabled();

	await dialog.getByRole('button', { name: 'Select all' }).click();
	await first.click();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog).not.toBeInTheDocument();
	await open();
	await expect.element(first).not.toBeChecked();
	await expect.element(second).toBeChecked();

	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(state.requests.map(({ links }) => links.map((link) => link.destination))).toEqual([
		['https://other.example/b']
	]);
	await expect.element(page.getByTestId('composer-links')).toHaveTextContent('1 of 2 tracked');

	// The tracked URL is listed as done, and the other one is still not chosen.
	await open();
	const tracked = dialog.getByRole('region', { name: 'Tracked', exact: true });
	await expect.element(tracked.getByText('https://other.example/b')).toBeVisible();
	await expect.element(tracked.getByText('go.studio.example/s1')).toBeVisible();
	await expect.element(second).not.toBeInTheDocument();
	await expect.element(first).not.toBeChecked();
});

it('confirms a return to the original URL without choosing it again', async () => {
	const state = harness();
	show(state, ['one']);
	await page.getByRole('textbox', { name: 'Post text' }).click();
	await userEvent.keyboard(`${URL_A} `);
	const dialog = page.getByTestId('composer-links-dialog');
	const choice = dialog.getByRole('checkbox', { name: URL_A });

	// One URL is an obvious choice, so it stays a single step.
	await page.getByTestId('composer-links').click();
	await expect.element(choice).toBeChecked();
	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog).not.toBeInTheDocument();

	await page.getByTestId('composer-links').click();
	await dialog.getByRole('button', { name: 'Use original URL' }).click();
	expect(posts[0].trackedLinks).toBeUndefined();
	await expect.element(choice).not.toBeChecked();
	await expect.element(dialog.getByText('Original URL restored')).toBeVisible();
	await expect.element(page.getByText('Tracking clicks')).not.toBeInTheDocument();
	const done = dialog.getByRole('button', { name: 'Done' });
	await expect.element(done).toHaveFocus();
	await done.click();
	await expect.element(dialog).not.toBeInTheDocument();

	await page.getByTestId('composer-links').click();
	await expect.element(choice).not.toBeChecked();
	expect(state.requests).toHaveLength(1);
});

it('keeps choices and assignments on their URL when identical copies are typed earlier', async () => {
	const state = harness();
	show(state, ['one']);
	const editor = page.getByRole('textbox', { name: 'Post text' });
	const typeAtStart = async (text: string) => {
		await editor.click();
		await userEvent.keyboard(`{Control>}{Home}{/Control}{Meta>}{ArrowUp}{/Meta}${text}`);
	};
	await editor.click();
	await userEvent.keyboard(`Intro ${URL_A} https://other.example/b `);
	const dialog = page.getByTestId('composer-links-dialog');
	const copies = dialog.getByRole('checkbox', { name: URL_A });

	// Track the second URL, then choose the first without tracking it yet.
	await page.getByTestId('composer-links').click();
	await dialog.getByRole('checkbox', { name: 'https://other.example/b' }).click();
	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	await page.getByTestId('composer-links').click();
	await copies.click();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog).not.toBeInTheDocument();

	await typeAtStart(`https://other.example/b ${URL_A} `);
	await typeAtStart(`${URL_A} https://other.example/b `);
	const text = posts[0].content;
	const tracked = text.lastIndexOf('https://other.example/b');
	expect(posts[0].trackedLinks).toEqual([
		expect.objectContaining({ start: tracked, end: tracked + 'https://other.example/b'.length })
	]);

	await page.getByTestId('composer-links').click();
	await expect.element(copies.nth(0)).not.toBeChecked();
	await expect.element(copies.nth(1)).not.toBeChecked();
	await expect.element(copies.nth(2)).toBeChecked();
	await dialog.getByRole('button', { name: 'Track', exact: true }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	const original = text.lastIndexOf(URL_A);
	expect(posts[0].trackedLinks?.map(({ start }) => start).sort((a, b) => a - b)).toEqual([
		original,
		tracked
	]);
});
