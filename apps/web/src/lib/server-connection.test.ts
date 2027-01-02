import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGatewayFailure, ServerConnection } from './server-connection.svelte.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('server connection', () => {
	it('does not report an outage for one failed request while OpenPost still answers', async () => {
		const probe = vi.fn(async () => 'online' as const);
		const connection = new ServerConnection(probe);
		connection.suspect();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(probe).toHaveBeenCalledTimes(1);
		expect(connection.status).toBe('online');
	});

	it('keeps asking with longer waits and recovers without help', async () => {
		let answers = false;
		const probe = vi.fn(async () => (answers ? 'online' : 'unreachable'));
		const connection = new ServerConnection(probe);
		connection.suspect();
		connection.suspect();
		await vi.advanceTimersByTimeAsync(0);
		expect(probe).toHaveBeenCalledTimes(1);
		expect(connection.status).toBe('unreachable');
		const firstWait = connection.waitMs;
		await vi.advanceTimersByTimeAsync(firstWait);
		expect(probe).toHaveBeenCalledTimes(2);
		expect(connection.waitMs).toBeGreaterThan(firstWait);
		const goesOn = vi.fn();
		void connection.whenReachable().then(goesOn);
		await vi.advanceTimersByTimeAsync(0);
		expect(probe).toHaveBeenCalledTimes(3);
		expect(goesOn).not.toHaveBeenCalled();

		answers = true;
		await vi.advanceTimersByTimeAsync(connection.waitMs);
		expect(connection.status).toBe('online');
		expect(goesOn).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(probe).toHaveBeenCalledTimes(4);
	});
});

describe('asking the server', () => {
	const problem = (status: number, code: string) =>
		new Response(JSON.stringify({ status, code }), {
			status,
			headers: { 'content-type': 'application/problem+json' }
		});
	afterEach(() => vi.unstubAllGlobals());

	async function statusAfter(ready: Response) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (path: string) => (path.endsWith('/health') ? new Response('{}') : ready))
		);
		const connection = new ServerConnection();
		await connection.check();
		return connection.status;
	}

	it('names a database that is away, and nothing else that is not ready', async () => {
		expect(await statusAfter(problem(503, 'database_unavailable'))).toBe('database');
		expect(await statusAfter(problem(503, 'service_unavailable'))).toBe('online');
		expect(await statusAfter(new Response('{}'))).toBe('online');
	});
});

it('tells a proxy failure from a problem OpenPost reported', () => {
	const problem = { status: 503, headers: { 'content-type': 'application/problem+json' } };
	expect(isGatewayFailure(new Response('{}', problem))).toBe(false);
	expect(isGatewayFailure(new Response('<html>', { status: 502 }))).toBe(true);
	expect(isGatewayFailure(new Response('', { status: 404 }))).toBe(false);
});
