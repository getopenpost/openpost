import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface Call {
	method: string;
	path: string;
	key: string | null;
	body: { name?: string; is_default?: boolean; source_text?: string; scheduled_at?: string };
}

const calls: Call[] = [];
let answer: (call: Call) => Response;

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const request = input instanceof Request ? input : new PageRequest(input, init);
	const text = await request.clone().text();
	const call = {
		method: request.method,
		path: new URL(request.url).pathname.replace('/api/v1', ''),
		key: request.headers.get('Idempotency-Key'),
		body: text ? JSON.parse(text) : {}
	};
	calls.push(call);
	return answer(call);
}
// Browsers resolve the API client's relative URLs against the page; Node does not.
class PageRequest extends Request {
	constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input instanceof Request ? input : new URL(String(input), 'http://app.test'), init);
	}
}
const stored = new Map<string, string>();
function stubBrowser(): void {
	vi.stubGlobal('Request', PageRequest);
	vi.stubGlobal('fetch', fakeFetch);
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => void stored.set(key, value),
		removeItem: (key: string) => void stored.delete(key)
	});
}
// The API client captures fetch when its module loads, so stub it first.
stubBrowser();
vi.resetModules();
const { WebsiteStart } = await import('./start.svelte.ts');
const { websiteStartSaver } = await import('./save.ts');
const { websiteAddress } = await import('./address.ts');

const json = <Body>(body: Body, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

/** Sends the text in pieces that cut through lines, as a network does. */
function streamed(lines: object[], ending = '\n') {
	const text = lines.map((line) => JSON.stringify(line)).join('\n') + ending;
	return new Response(
		new ReadableStream({
			start(controller) {
				for (let at = 0; at < text.length; at += 37)
					controller.enqueue(new TextEncoder().encode(text.slice(at, at + 37)));
				controller.close();
			}
		}),
		{ headers: { 'Content-Type': 'application/x-ndjson' } }
	);
}

const site = { url: 'https://harbourlog.app/', host: 'harbourlog.app', name: 'Harbourlog' };
const findings = [
	{ type: 'started' },
	{ type: 'page', page: { ...site, language: 'en' } },
	{ type: 'logo' },
	{ type: 'colors', colors: [{ role: 'main', value: '#0f3d4c' }] },
	{ type: 'heartbeat' },
	{ type: 'fonts' },
	{ type: 'pages', pages: ['https://www.harbourlog.app/notes/caf%C3%A9/'] },
	{
		type: 'voice',
		voice: { sentences: 'short', person: 'i', emoji: false, exclamation: false, examples: ['One.'] }
	},
	{
		type: 'posts',
		posts: [
			{
				purpose: 'what',
				text: 'A logbook for boats.',
				source: 'A logbook for boats.',
				source_url: 'https://harbourlog.app/',
				starter: true
			},
			{
				purpose: 'question',
				text: 'Add one photo.',
				source: 'Add one photo.',
				source_url: 'https://www.harbourlog.app/notes/caf%C3%A9/',
				starter: true
			}
		]
	},
	{ type: 'done' }
];

beforeEach(() => {
	stubBrowser();
	stored.clear();
	calls.length = 0;
	answer = () => streamed(findings);
});
afterAll(() => vi.unstubAllGlobals());

describe('reading a website', () => {
	it('releases the response as soon as the server finishes the reading', async () => {
		const cancel = vi.fn();
		let end!: () => void;
		answer = () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"type":"done"}\n'));
						end = () => controller.close();
					},
					cancel
				})
			);
		const start = new WebsiteStart('ws');
		const reading = start.read('example.org');
		try {
			await vi.waitFor(() => expect(start.phase).toBe('ready'));
			expect(cancel).toHaveBeenCalledOnce();
		} finally {
			if (!cancel.mock.calls.length) end();
			await reading;
		}
	});

	it('puts every finding in place and describes a measured voice in words', async () => {
		const start = new WebsiteStart('ws-1');
		await start.read('harbourlog.app');

		expect(start.phase).toBe('ready');
		expect(start.found.complete).toBe(true);
		expect(start.found.colors).toMatchObject([{ name: 'Main color', value: '#0f3d4c' }]);
		expect(start.found.voice).toBe('Short sentences. Says “I”. No emoji.');
		// A borrowed sentence stays marked as the site's own only while it is unchanged.
		expect(start.found.posts.map(({ text, from, verbatim }) => ({ text, from, verbatim }))).toEqual(
			[
				{ text: 'A logbook for boats.', from: 'harbourlog.app', verbatim: true },
				{
					text: 'Add one photo.\n\nWhat would you ask us about this?',
					from: 'harbourlog.app/notes/café',
					verbatim: false
				}
			]
		);
	});

	it('keeps what was found when the connection drops, also after a reload', async () => {
		answer = () => streamed(findings.slice(0, 4));
		const start = new WebsiteStart('ws-1');
		await start.read('harbourlog.app');
		expect(start.phase).toBe('ready');
		expect(start.found.complete).toBe(false);

		start.keep();
		const reloaded = new WebsiteStart('ws-1');
		expect(reloaded.restore('harbourlog.app')).toBe(true);
		expect(reloaded.found.colors[0].value).toBe('#0f3d4c');
		expect(new WebsiteStart('ws-1').restore('other.example')).toBe(false);
		expect(new WebsiteStart('ws-2').restore('')).toBe(false);
	});

	it('says why a site could not be read', async () => {
		answer = () => streamed([{ type: 'started' }, { type: 'error', code: 'blocked' }]);
		const start = new WebsiteStart('ws-1');
		await start.read('https://www.harbourlog.app/about');
		expect(start.phase).toBe('failed');
		expect(start.failure).toBe('harbourlog.app does not let OpenPost read it.');

		answer = () => streamed([{ type: 'error', code: 'profile' }]);
		await start.read('x.com/harbourlog');
		expect(start.failure).toBe('That is a profile on x.com. Use your own website instead.');
	});

	it('accepts an address the way people type it', () => {
		expect(
			['harbourlog.app', ' https://a.example/about ', 'padaria.pt/loja'].map(websiteAddress)
		).toEqual(['harbourlog.app', 'https://a.example/about', 'padaria.pt/loja']);
		expect(
			['', 'harbourlog', 'two words.com', 'mailto:me@a.example', 'ftp://a.example'].map(
				websiteAddress
			)
		).toEqual(['', '', '', '', '']);
	});
});

describe('saving a website start', () => {
	const voice = (definition: { examples: Array<{ text: string }> }) => ({
		id: 'voice-1',
		name: 'Default',
		is_default: true,
		revision: 4,
		definition
	});

	async function ready() {
		const start = new WebsiteStart('ws-1');
		await start.read('harbourlog.app');
		start.found.colors = [];
		calls.length = 0;
		return start;
	}

	it('adds a voice beside one the person already taught', async () => {
		const start = await ready();
		answer = (call) =>
			call.path === '/voice-profiles' && call.method === 'GET'
				? json([voice({ examples: [{ text: 'Mine.' }] })])
				: json({ id: 'saved' }, 200);
		const save = websiteStartSaver('ws-1', start);
		await Promise.all([save(), save()]);
		const written = calls.filter(
			({ path, method }) => path.startsWith('/voice-profiles') && method !== 'GET'
		);
		expect(written).toMatchObject([
			{ method: 'POST', body: { name: 'Harbourlog', is_default: false } }
		]);
	});

	it('repeats only the drafts that were not saved, and leaves removed ones out', async () => {
		const start = await ready();
		start.found.voice = '';
		start.found.posts.push({ ...start.found.posts[0], id: 'removed', text: 'No.', removed: true });
		let refused = false;
		answer = (call) => {
			if (!refused && call.body.source_text?.startsWith('Add one photo.')) {
				refused = true;
				return json({ status: 503 }, 503);
			}
			return json({ id: 'saved' });
		};
		const save = websiteStartSaver('ws-1', start);
		await expect(save()).rejects.toThrow();
		expect(await save()).toEqual({ drafts: 2 });
		const drafts = calls.filter(({ path }) => path === '/publications');
		expect(drafts).toHaveLength(3);
		expect(drafts[2].key).toBe(drafts[1].key);
		expect(drafts[0].key).not.toBe(drafts[1].key);
		expect(drafts.every(({ body }) => !('scheduled_at' in body))).toBe(true);
	});
});
