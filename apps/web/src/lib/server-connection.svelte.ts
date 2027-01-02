import { observeBrowserConnection } from '#lib/browser-connection.ts';
import { errorStatus } from '#lib/errors.ts';

/** The problem code of every answer OpenPost could not give because its database is away. */
const DATABASE_UNAVAILABLE = 'database_unavailable';

type ServerAnswer = 'online' | 'database' | 'unreachable';

/**
 * `offline` is the browser's own report; `unreachable` means OpenPost stopped answering, and
 * `database` that it answers but cannot reach its database.
 */
export type ServerConnectionStatus = ServerAnswer | 'offline';

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 15_000;
const PROBE_TIMEOUT_MS = 6_000;

async function askServer(): Promise<ServerAnswer> {
	const ask = (path: string) =>
		fetch(path, {
			cache: 'no-store',
			credentials: 'omit',
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
		});
	try {
		if (!(await ask('/api/v1/health')).ok) return 'unreachable';
		return (await isDatabaseOutage(await ask('/api/v1/ready'))) ? 'database' : 'online';
	} catch {
		return 'unreachable';
	}
}

/**
 * Whether OpenPost can be used. A failed request only raises the question: the server's own checks
 * confirm it, so one blocked or broken request never reports an outage. While the server is away
 * this keeps asking, with longer waits, and at once when the browser reconnects or the person
 * returns to the tab.
 */
export class ServerConnection {
	status = $state<ServerConnectionStatus>('online');
	/** The wait before the next attempt, or 0 while one is running. */
	waitMs = $state(0);
	#timer: ReturnType<typeof setTimeout> | undefined;
	#probing: Promise<void> | null = null;
	#failures = 0;
	#browserOnline = true;
	#waiting: (() => void)[] = [];
	readonly #probe: () => Promise<ServerAnswer>;

	constructor(probe: () => Promise<ServerAnswer> = askServer) {
		this.#probe = probe;
	}

	/** Follows the browser's connection until the returned cleanup runs. */
	watch(): () => void {
		const stop = observeBrowserConnection((online) => {
			this.#browserOnline = online;
			if (!online) this.#lost();
			else if (this.status !== 'online') void this.check();
		});
		const onVisible = () => {
			if (document.visibilityState === 'visible' && this.status !== 'online') void this.check();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			stop();
			document.removeEventListener('visibilitychange', onVisible);
			clearTimeout(this.#timer);
		};
	}

	/** A request got no answer, or one that says OpenPost or its database is away. */
	suspect() {
		if (this.status === 'online') void this.check();
	}

	/** Asks now. Repeated calls share one attempt. */
	check(): Promise<void> {
		this.#probing ??= this.#attempt().finally(() => (this.#probing = null));
		return this.#probing;
	}

	/** Resolves once OpenPost answers, for a page that cannot go on without it. */
	whenReachable(): Promise<void> {
		return new Promise((resolve) => {
			this.#waiting.push(resolve);
			void this.check();
		});
	}

	async #attempt() {
		clearTimeout(this.#timer);
		this.waitMs = 0;
		const answer = await this.#probe();
		if (answer === 'online') {
			this.#failures = 0;
			this.status = 'online';
			for (const resolve of this.#waiting.splice(0)) resolve();
			return;
		}
		this.#lost(answer);
	}

	#lost(answer: Exclude<ServerAnswer, 'online'> = 'unreachable') {
		clearTimeout(this.#timer);
		this.status = this.#browserOnline ? answer : 'offline';
		this.waitMs = Math.min(FIRST_WAIT_MS * 1.5 ** this.#failures++, LONGEST_WAIT_MS);
		this.#timer = setTimeout(() => void this.check(), this.waitMs);
	}
}

export const serverConnection = new ServerConnection();

/** Nothing answered, or only something in front of OpenPost, as while it restarts. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught exceptions are untyped.
export function wasUnanswered(error: unknown): boolean {
	return error instanceof TypeError || [502, 503, 504].includes(errorStatus(error) ?? 0);
}

/** A 5xx that OpenPost did not write: its own problems are JSON, a proxy's are not. */
export function isGatewayFailure(response: Response): boolean {
	return response.status >= 500 && !(response.headers.get('content-type') ?? '').includes('json');
}

/** An answer OpenPost could not give because its database is away. Leaves the body unread. */
export async function isDatabaseOutage(response: Response): Promise<boolean> {
	if (response.status < 500 || isGatewayFailure(response)) return false;
	try {
		const problem: { code?: string } | null = await response.clone().json();
		return problem?.code === DATABASE_UNAVAILABLE;
	} catch {
		return false;
	}
}
