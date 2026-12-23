import { errorStatus } from '#lib/errors.ts';

const FIRST_WAIT_MS = 3000;
const LONGEST_WAIT_MS = 30_000;

/** The same request can work in a moment: no answer, a busy server, or one that is restarting. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught exceptions are untyped.
export function isTemporaryFailure(error: unknown): boolean {
	const status = errorStatus(error);
	if (status === undefined) return error instanceof TypeError;
	return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Runs failed work again by itself, waiting longer after each failure. */
export class RetryLater {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private failures = 0;

	constructor(private readonly run: () => void) {}

	schedule() {
		this.cancel();
		const wait = Math.min(FIRST_WAIT_MS * 2 ** this.failures, LONGEST_WAIT_MS);
		this.failures += 1;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.run();
		}, wait);
	}

	/** Drops the planned attempt and keeps the wait it had reached. */
	cancel() {
		clearTimeout(this.timer);
		this.timer = undefined;
	}

	/** The work succeeded or no longer applies. */
	reset() {
		this.cancel();
		this.failures = 0;
	}
}
