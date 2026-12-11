// Adapted from FreeCut's effect and transition previews (MIT).
interface Waiter<Frame> {
	signal?: AbortSignal;
	resolve: (frame: Frame | null) => void;
}

type Render<Frame> = (hasWaiters: () => boolean) => Promise<Frame | null>;

interface Job<Frame> {
	key: string;
	render: Render<Frame>;
	waiters: Waiter<Frame>[];
}

function hasWaiters<Frame>(job: Job<Frame>): boolean {
	job.waiters = job.waiters.filter((waiter) => {
		if (!waiter.signal?.aborted) return true;
		waiter.resolve(null);
		return false;
	});
	return job.waiters.length > 0;
}

/** Coalesce requests by key, including while a frame is being rendered. */
export function createPosterQueue<Frame extends object>(perFrame: number) {
	const cache = new Map<string, Frame>();
	const jobs = new Map<string, Job<Frame>>();
	let scheduled = false;

	function schedule() {
		if (scheduled || !jobs.size) return;
		scheduled = true;
		const run = () => void drain();
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- SSR and unit tests may not expose the optional browser scheduler.
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
		else queueMicrotask(run);
	}

	async function drain() {
		const batch: Job<Frame>[] = [];
		for (const job of jobs.values()) {
			if (hasWaiters(job)) batch.push(job);
			else jobs.delete(job.key);
			if (batch.length === perFrame) break;
		}
		for (const job of batch) {
			const poster = await job.render(() => hasWaiters(job)).catch(() => null);
			if (poster) cache.set(job.key, poster);
			jobs.delete(job.key);
			for (const waiter of job.waiters) waiter.resolve(waiter.signal?.aborted ? null : poster);
		}
		scheduled = false;
		schedule();
	}

	return (
		key: string,
		signal: AbortSignal | undefined,
		render: Render<Frame>
	): Promise<Frame | null> => {
		const cached = cache.get(key);
		if (cached) return Promise.resolve(cached);
		if (signal?.aborted) return Promise.resolve(null);
		return new Promise((resolve) => {
			const job = jobs.get(key);
			if (job) job.waiters.push({ signal, resolve });
			else jobs.set(key, { key, render, waiters: [{ signal, resolve }] });
			schedule();
		});
	};
}
