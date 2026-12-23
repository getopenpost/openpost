import { createQuery } from '@tanstack/svelte-query';
import {
	freePostingTimesQueryOptions,
	schedulingQueryKeys,
	type FreePostingTimesInput
} from '@openpost/query-catalog';
import { isFutureSchedule } from '#lib/components/compose/schedule-timezone.ts';
import { publicationInvalidationForWorkspace } from '#lib/publication-invalidation.ts';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { ui } from '#lib/stores/ui.svelte.ts';

interface FreeTimesRequest extends FreePostingTimesInput {
	workspaceId: string;
	enabled: boolean;
}

/**
 * The posting times no post holds yet. The server decides, so every place that offers a time
 * offers the same ones. Call during component setup.
 */
export function createFreeTimes(request: () => FreeTimesRequest, now: () => number) {
	const query = createQuery(() => {
		const { workspaceId, enabled, ...input } = request();
		return {
			...freePostingTimesQueryOptions(schedulingQueryAPI, workspaceId, input),
			enabled: enabled && Boolean(workspaceId && input.from && input.to)
		};
	});

	let handled = ui.publicationInvalidations.revision;
	$effect(() => {
		const batch = ui.publicationInvalidations;
		if (batch.revision === handled) return;
		handled = batch.revision;
		const { workspaceId } = request();
		if (!publicationInvalidationForWorkspace(batch, workspaceId)) return;
		void queryClient.invalidateQueries({
			queryKey: schedulingQueryKeys.freePostingTimesRoot(workspaceId)
		});
	});

	const byDay = $derived.by(() => {
		const days = new Map<string, string[]>();
		const earliest = now() + (request().randomDelayMinutes ?? 0) * 60_000;
		for (const { at, date, time } of query.data ?? []) {
			if (!isFutureSchedule(at, earliest)) continue;
			const times = days.get(date);
			if (times) times.push(time);
			else days.set(date, [time]);
		}
		return days;
	});

	return {
		get ready() {
			return query.data !== undefined;
		},
		/** The free times of one local day as "HH:MM", earliest first. */
		on: (day: string): readonly string[] => byDay.get(day) ?? []
	};
}
