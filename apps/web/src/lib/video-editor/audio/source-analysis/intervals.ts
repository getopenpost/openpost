/**
 * Runs of evenly spaced beeps, so a 45 second interval timer reads as one run
 * with its period instead of a list of times.
 */

export interface IntervalRun {
	periodSeconds: number;
	startSeconds: number;
	endSeconds: number;
	/** Beeps heard. The run has `count + missing.length` steps. */
	count: number;
	/** Times where the rhythm expects a beep that was not heard. */
	missing: number[];
}

const MIN_RUN = 3;
const MIN_PERIOD_SECONDS = 0.4;
const MAX_PERIOD_SECONDS = 600;

function tolerance(period: number): number {
	return Math.min(0.3, period * 0.1);
}

/** Follows one period from `first`, stepping over single gaps, while three of four steps are heard. */
function follow(
	times: readonly number[],
	first: number,
	second: number
): IntervalRun & { used: number[] } {
	const start = times[first]!;
	let period = times[second]! - start;
	const used = [first, second];
	const missing: number[] = [];
	let steps = 1;
	let index = second + 1;
	let skipped: number[] = [];
	while (skipped.length < 2) {
		const expected = times[used.at(-1)!]! + period * (skipped.length + 1);
		if (expected > times.at(-1)! + tolerance(period)) break;
		while (index < times.length && times[index]! < expected - tolerance(period)) index++;
		if (index < times.length && Math.abs(times[index]! - expected) <= tolerance(period)) {
			if (skipped.length > 0 && missing.length + skipped.length > (used.length + 1) / 3) break;
			steps += skipped.length + 1;
			missing.push(...skipped);
			skipped = [];
			used.push(index);
			period = (times[index]! - start) / steps;
			index++;
		} else skipped.push(expected);
	}
	return {
		periodSeconds: period,
		startSeconds: start,
		endSeconds: times[used.at(-1)!]!,
		count: used.length,
		missing,
		used
	};
}

/** Longest runs first, each beep in one run. A lone pair counts only at a period another run proves. */
export function beepIntervals(beeps: readonly number[]): IntervalRun[] {
	let times = [...beeps].sort((left, right) => left - right);
	const runs: IntervalRun[] = [];
	const take = (accept: (run: IntervalRun) => boolean): boolean => {
		let best: ReturnType<typeof follow> | null = null;
		for (let first = 0; first < times.length - 1; first++) {
			if (best && times.length - first < best.count) break;
			for (let second = first + 1; second < times.length; second++) {
				const gap = times[second]! - times[first]!;
				if (gap < MIN_PERIOD_SECONDS) continue;
				if (gap > MAX_PERIOD_SECONDS) break;
				const run = follow(times, first, second);
				if (!accept(run)) continue;
				if (
					!best ||
					run.count > best.count ||
					(run.count === best.count && run.periodSeconds < best.periodSeconds)
				)
					best = run;
			}
		}
		if (!best) return false;
		const { used, ...run } = best;
		const taken = new Set(used);
		times = times.filter((_, index) => !taken.has(index));
		runs.push(run);
		return true;
	};
	while (take((run) => run.count >= MIN_RUN));
	const proven = runs.map((run) => run.periodSeconds);
	while (
		take(
			(run) =>
				run.count === 2 &&
				proven.some((period) => Math.abs(period - run.periodSeconds) <= tolerance(period))
		)
	);
	return runs.sort((left, right) => left.startSeconds - right.startSeconds);
}
