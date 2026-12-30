/*
 * Concise reply shapers for bulk timeline commands. Small edits keep their
 * exact list shape; large edits report counts, a short head/tail sample, and
 * how to inspect the rest so replies stay under ~4 KB on long edits.
 */

export const TIMELINE_INSPECT_HINT =
	'Use timeline_inspect with compact: true to inspect the remaining clips.';

export function summarizeIds(
	ids: readonly string[],
	options: {
		listKey: string;
		countKey: string;
		sampleKey: string;
		maxFull?: number;
		head?: number;
		tail?: number;
		omitEmpty?: boolean;
		inspectHint?: string;
	}
): Record<string, unknown> {
	const maxFull = options.maxFull ?? 12;
	if (ids.length === 0 && options.omitEmpty) return {};
	if (ids.length <= maxFull) return { [options.listKey]: ids };
	const head = options.head ?? 3;
	const tail = options.tail ?? 2;
	return {
		[options.countKey]: ids.length,
		[options.sampleKey]: [...ids.slice(0, head), ...ids.slice(-tail)],
		inspect: options.inspectHint ?? TIMELINE_INSPECT_HINT
	};
}

export function summarizeRecords<T>(
	items: readonly T[],
	options: {
		listKey: string;
		countKey: string;
		headKey: string;
		tailKey: string;
		maxFull?: number;
		head?: number;
		tail?: number;
		omitEmpty?: boolean;
		inspectHint?: string;
	}
): Record<string, unknown> {
	const maxFull = options.maxFull ?? 12;
	if (items.length === 0 && options.omitEmpty) return {};
	if (items.length <= maxFull) return { [options.listKey]: items };
	const head = options.head ?? 3;
	const tail = options.tail ?? 2;
	return {
		[options.countKey]: items.length,
		[options.headKey]: items.slice(0, head),
		[options.tailKey]: items.slice(-tail),
		inspect: options.inspectHint ?? TIMELINE_INSPECT_HINT
	};
}
