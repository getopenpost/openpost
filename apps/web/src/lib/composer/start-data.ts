import { nextPostingSlotQueryOptions, workspaceSetupQueryOptions } from '@openpost/query-catalog';
import {
	loadCapabilityCatalog,
	loadWorkspaceAccounts,
	loadWorkspaceSocialSets
} from '#lib/api/performance-cache.ts';
import { loadPreview } from '#lib/components/composer-preview.svelte';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { queryVoiceProfiles } from '#lib/query/voice-profiles.ts';
import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
import { SIDE_PREVIEW_WIDTH, sidePreviewWanted } from './side-preview.ts';

/**
 * Everything the first frame of a new post shows, so nothing in it changes a moment later.
 * app.html starts the same reads beside the downloads. A failed one stays with the control that
 * reads it.
 */
export function loadComposerStart(workspaceId: string) {
	return Promise.allSettled([
		loadWorkspaceAccounts(workspaceId),
		loadWorkspaceSocialSets(workspaceId),
		loadCapabilityCatalog(),
		queryVoiceProfiles(workspaceId),
		queryClient.query(nextPostingSlotQueryOptions(schedulingQueryAPI, workspaceId)),
		queryClient.query(workspaceSetupQueryOptions(workspaceSettingsQueryAPI, workspaceId)),
		sidePreviewWanted() && matchMedia(SIDE_PREVIEW_WIDTH).matches ? loadPreview() : undefined
	]);
}
