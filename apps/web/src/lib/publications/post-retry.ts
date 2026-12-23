import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';
import { openPostQueryKeys } from '@openpost/query-catalog';
import type { Destination } from './destination-state.ts';

type Publication = components['schemas']['PublicationResponse'];

/** Sends the refused networks again, unchanged. True when at least one was queued. */
export async function retryDestinations(
	publication: Publication,
	destinations: readonly Destination[]
): Promise<boolean> {
	const { id, workspace_id: workspaceId } = publication;
	const session = captureQueryMutationSession();
	let sent = false;
	try {
		for (const destination of destinations) {
			const { error } = await client.POST('/publications/{id}/renditions/{account_id}/retry', {
				params: {
					path: { id, account_id: destination.social_account_id },
					query: { target_key: destination.target_key }
				}
			});
			if (error) throw error;
			sent = true;
		}
	} catch (cause) {
		if (queryMutationSessionIsCurrent(session)) {
			showToast(toUserMessage(cause, m.activity_delivery_failed()), 'error');
		}
	}
	if (!sent || !queryMutationSessionIsCurrent(session)) return false;
	await queryClient.invalidateQueries({
		queryKey: openPostQueryKeys.publications.detail(workspaceId, id),
		exact: true
	});
	ui.invalidatePublications({ workspaceId, scopes: ['activity', 'calendar'] }, { immediate: true });
	return true;
}
