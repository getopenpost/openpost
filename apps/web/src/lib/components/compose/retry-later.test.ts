import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiProblem } from '#lib/errors.ts';
import { isTemporaryFailure, RetryLater } from './retry-later';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('waits longer after each failure, up to half a minute, and starts over once it works', () => {
	const waits: number[] = [];
	let planned = 0;
	const retry = new RetryLater(() => {
		waits.push(Date.now() - planned);
		planned = Date.now();
		retry.schedule();
	});
	planned = Date.now();
	retry.schedule();
	vi.advanceTimersByTime(105_000);
	expect(waits).toEqual([3000, 6000, 12_000, 24_000, 30_000, 30_000]);

	retry.reset();
	waits.length = 0;
	planned = Date.now();
	retry.schedule();
	vi.advanceTimersByTime(3000);
	expect(waits).toEqual([3000]);
	retry.cancel();
	vi.advanceTimersByTime(60_000);
	expect(waits).toHaveLength(1);
});

it('retries what can pass by itself and leaves refusals alone', () => {
	expect(isTemporaryFailure(new TypeError('Failed to fetch'))).toBe(true);
	for (const status of [408, 429, 500, 502, 503])
		expect(isTemporaryFailure(new ApiProblem(status, ''))).toBe(true);
	for (const status of [400, 403, 404, 409, 422])
		expect(isTemporaryFailure(new ApiProblem(status, ''))).toBe(false);
	expect(isTemporaryFailure(new Error('session_inactive'))).toBe(false);
});
