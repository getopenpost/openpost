import {
	capabilityCatalogQueryOptions,
	nextPostingSlotQueryOptions,
	voiceProfilesQueryOptions,
	workspaceAccountsQueryOptions,
	workspaceSetupQueryOptions,
	workspaceSocialSetsQueryOptions
} from '@openpost/query-catalog';
import type { QueryKey } from '@tanstack/svelte-query';
import { loadPreview } from '#lib/components/composer-preview.svelte';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
import { SIDE_PREVIEW_WIDTH, sidePreviewWanted } from './side-preview.ts';

/**
 * Everything the first frame of a new post shows, so nothing in it changes a moment later.
 * Answers this browser kept from last time (start-answers.ts) need no waiting, and app.html starts
 * the same reads beside the downloads. A failed one stays with the control that reads it.
 */
export function loadComposerStart(workspaceId: string) {
	// The composer reads these once instead of following them.
	const accounts = workspaceAccountsQueryOptions(queryAPI, workspaceId);
	const socialSets = workspaceSocialSetsQueryOptions(queryAPI, workspaceId);
	const capabilities = capabilityCatalogQueryOptions(queryAPI);
	corrections = Promise.all([
		correctKept(accounts.queryKey, () => queryClient.query({ ...accounts, staleTime: 0 })),
		correctKept(socialSets.queryKey, () => queryClient.query({ ...socialSets, staleTime: 0 })),
		correctKept(capabilities.queryKey, () => queryClient.query({ ...capabilities, staleTime: 0 }))
	]).then((corrected) => corrected.includes(true));
	return Promise.allSettled([
		queryClient.query(accounts),
		queryClient.query(socialSets),
		queryClient.query(capabilities),
		queryClient.query({
			...voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId),
			staleTime: Infinity
		}),
		queryClient.query({
			...nextPostingSlotQueryOptions(schedulingQueryAPI, workspaceId),
			staleTime: Infinity
		}),
		queryClient.query({
			...workspaceSetupQueryOptions(workspaceSettingsQueryAPI, workspaceId),
			staleTime: Infinity
		}),
		sidePreviewWanted() && matchMedia(SIDE_PREVIEW_WIDTH).matches ? loadPreview() : undefined
	]);
}

let corrections: Promise<boolean> = Promise.resolve(false);

/** Whether the server's accounts, sets or network rules differ from the ones a start opened with. */
export function composerStartCorrected(): Promise<boolean> {
	return corrections;
}

/** Opens with a kept answer while asking for the server's. Resolves to whether they differ. */
async function correctKept<T>(key: QueryKey, ask: () => Promise<T>): Promise<boolean> {
	const kept = queryClient.getQueryState(key);
	if (kept?.data === undefined || kept.dataUpdatedAt !== 0) return false;
	queryClient.setQueryData(key, kept.data);
	await ask().catch(() => undefined);
	// The cache keeps the object it had when the new answer says the same.
	return queryClient.getQueryData(key) !== kept.data;
}
