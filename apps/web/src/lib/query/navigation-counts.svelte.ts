import {
	publicationReviewInboxQueryOptions,
	workflowRunSummariesQueryOptions
} from '@openpost/query-catalog';
import { createQuery } from '@tanstack/svelte-query';
import {
	canReviewInWorkspace,
	isConfinedApprover,
	type PrimaryNavigationItem
} from '#lib/app-navigation.ts';
import { navigationLabel } from '#lib/navigation-presentation.ts';
import { m } from '#lib/paraglide/messages.js';
import { inboxUnreadQueryOptions, inboxUnreadTotal } from '#lib/query/inbox.ts';
import { publicationReviewQueryAPI } from '#lib/query/publication-reviews.ts';
import { runsWaitingForApproval, workflowQueryAPI } from '#lib/query/workflows.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

type NavigationID = PrimaryNavigationItem['id'];

/**
 * What waits behind each destination. The sidebar, the phone's bottom bar and its More menu all
 * read it here, so their numbers cannot disagree.
 */
export function createNavigationCounts() {
	const workspace = $derived(workspaceCtx.currentWorkspace);
	const confined = $derived(isConfinedApprover(workspace));
	const inbox = createQuery(() => {
		const options = inboxUnreadQueryOptions(workspace?.id ?? '');
		return confined ? { ...options, enabled: false } : options;
	});
	// Posts waiting for this client, from the same read the Review page shows.
	const reviews = createQuery(() => ({
		...publicationReviewInboxQueryOptions(publicationReviewQueryAPI, workspace?.id ?? ''),
		enabled: Boolean(workspace?.client_reviews_enabled) && canReviewInWorkspace(workspace)
	}));
	// Automation runs that stopped to ask for approval, from the list Automations shows.
	const runs = createQuery(() => ({
		...workflowRunSummariesQueryOptions(workflowQueryAPI, workspace?.id ?? ''),
		enabled: Boolean(workspace?.id) && !confined,
		refetchInterval: 60_000
	}));

	function count(id: NavigationID): number {
		switch (id) {
			case 'communications':
				return inboxUnreadTotal(inbox.data);
			case 'review':
				return reviews.data?.items.length ?? 0;
			case 'workflows':
				return runsWaitingForApproval(runs.data);
			default:
				return 0;
		}
	}

	return {
		count,
		/** The destination's name with its count, for people who cannot see the number. */
		label(id: NavigationID): string {
			const waiting = count(id);
			const label = navigationLabel(id);
			if (!waiting) return label;
			return id === 'communications'
				? m.nav_unread_label({ label, count: waiting })
				: m.nav_waiting_label({ label, count: waiting });
		},
		/** Someone who sees a number on Automations wants the runs behind it. */
		href(item: PrimaryNavigationItem): string {
			return item.id === 'workflows' && count('workflows') ? '/workflows?tab=runs' : item.href;
		}
	};
}
