/**
 * Return `previous` when `next` holds the same elements in the same order.
 * Per-frame derived lists use it so unchanged membership keeps its identity
 * and keyed blocks or downstream derived values do not re-run.
 */
export function sameItems<T>(previous: T[], next: T[]): T[] {
	if (previous.length !== next.length) return next;
	for (let index = 0; index < next.length; index++) {
		if (previous[index] !== next[index]) return next;
	}
	return previous;
}
