import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type PlanningRunBody = {
	id: string;
	state: string;
	result?: { opportunities: Array<{ id: string }> };
	error_message?: string;
};

const requests: Array<{ method: string; url: string; idempotencyKey: string | null }> = [];
const replies: PlanningRunBody[] = [];

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const request = new Request(
		new URL(String(input instanceof Request ? input.url : input), 'http://app.test'),
		init
	);
	requests.push({
		method: input instanceof Request ? input.method : request.method,
		url: new URL(request.url).pathname,
		idempotencyKey: request.headers.get('Idempotency-Key')
	});
	const body = replies.shift() ?? { id: 'run-1', state: 'cancelled' };
	return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}
// Browsers resolve the API client's relative URLs against the page; Node does not.
class PageRequest extends Request {
	constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input instanceof Request ? input : new URL(String(input), 'http://app.test'), init);
	}
}
function stubBrowserNetwork(): void {
	vi.stubGlobal('Request', PageRequest);
	vi.stubGlobal('fetch', fakeFetch);
}
// The API client captures fetch when its module loads, so stub it first. Server
// test files share module instances, so load a fresh copy after the stub.
stubBrowserNetwork();
vi.resetModules();
const { discoverPublicationOpportunities, PLANNING_RUN_POLL_MS } = await import('./client.ts');
const { toUserMessage } = await import('#lib/errors.ts');

const request = { workspace_id: 'ws-1', platforms: ['linkedin'], limit: 4 };

describe('planning runs', () => {
	beforeEach(() => {
		stubBrowserNetwork();
		vi.useFakeTimers();
		requests.length = 0;
		replies.length = 0;
	});
	afterAll(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('starts the plan and polls until its ideas are ready', async () => {
		replies.push(
			{ id: 'run-1', state: 'queued' },
			{ id: 'run-1', state: 'running' },
			{ id: 'run-1', state: 'ready', result: { opportunities: [{ id: 'one' }] } }
		);
		const planned = discoverPublicationOpportunities(request);
		await vi.advanceTimersByTimeAsync(PLANNING_RUN_POLL_MS * 2);
		await expect(planned).resolves.toEqual({ opportunities: [{ id: 'one' }] });
		expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
			'POST /api/v1/publication-opportunities/discover',
			'GET /api/v1/publication-opportunities/discover/run-1',
			'GET /api/v1/publication-opportunities/discover/run-1'
		]);
		expect(requests[0].idempotencyKey).toBeTruthy();
	});

	it('resumes Scratchpad after navigation without cancelling or starting another paid run', async () => {
		replies.push({ id: 'existing', state: 'running' }, { id: 'existing', state: 'ready' });
		let id = '';
		const controller = new AbortController();
		const result = discoverPublicationOpportunities(request, controller.signal, {
			remember: (value) => {
				id = value;
			}
		});
		const stopped = expect(result).rejects.toMatchObject({ name: 'AbortError' });
		await vi.advanceTimersByTimeAsync(1);
		controller.abort();
		await stopped;
		expect(id).toBe('existing');
		const resumed = discoverPublicationOpportunities(request, undefined, {
			id,
			remember: () => {}
		});
		await vi.advanceTimersByTimeAsync(PLANNING_RUN_POLL_MS);
		await expect(resumed).resolves.toEqual({ opportunities: [] });
		expect(requests.map((request) => request.method + ' ' + request.url)).toEqual([
			'POST /api/v1/publication-opportunities/discover',
			'GET /api/v1/publication-opportunities/discover/existing'
		]);
	});
	it('says once what failed when a run ends without ideas', async () => {
		replies.push(
			{ id: 'run-1', state: 'queued' },
			{ id: 'run-1', state: 'failed', error_message: 'Publication discovery failed.' }
		);
		const found = discoverPublicationOpportunities(request).catch((cause: unknown) =>
			toUserMessage(cause, 'OpenPost could not find ideas. Try again.')
		);
		await vi.advanceTimersByTimeAsync(PLANNING_RUN_POLL_MS);
		await expect(found).resolves.toBe('OpenPost could not find ideas. Try again.');
	});

	it('cancels the server run when the caller aborts', async () => {
		replies.push({ id: 'run-1', state: 'queued' });
		const controller = new AbortController();
		const planned = discoverPublicationOpportunities(request, controller.signal);
		const assertion = expect(planned).rejects.toMatchObject({ name: 'AbortError' });
		await vi.advanceTimersByTimeAsync(10);
		controller.abort();
		await assertion;
		await vi.advanceTimersByTimeAsync(0);
		expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
			'POST /api/v1/publication-opportunities/discover',
			'POST /api/v1/publication-opportunities/discover/run-1/cancel'
		]);
	});
});
