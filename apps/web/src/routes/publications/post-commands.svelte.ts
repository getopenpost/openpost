import { externalHref, openExternal } from '#lib/leave-app.ts';
import { SvelteSet } from 'svelte/reactivity';
import { goto } from '$app/navigation';
import { activityPublicationsQueryOptions } from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
import { writeClipboardText } from '#lib/clipboard.ts';
import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
import { mostRecentlyUpdated } from '#lib/components/command-palette/post-commands.ts';
import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
import { buildDeliveryReport } from '#lib/delivery-report.ts';
import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
import { requestDestructiveAction } from '#lib/destructive-action.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	copyPublicationLink,
	duplicatePublicationAsDraft
} from '#lib/publications/post-actions.ts';
import { retryDestinations } from '#lib/publications/post-retry.ts';
import { publicationDeleteKind, publicationMenuEntries } from '#lib/publications/post-menu.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { showToast } from '#lib/toast.ts';
import { getPlatformKey, getPlatformName } from '#lib/utils.ts';
import {
	destinationUrl,
	liveDestinations,
	type Destination,
	type PostItem,
	type Publication
} from './post-item.ts';
import { dismissFailure, movePostToDrafts } from './post-moves.ts';

const postPath = (id: string) => resolveAppPath(`/publications/${encodeURIComponent(id)}`);

/** Everything that can be done to a post in the list, and the questions still open about it. */
export class PostCommands {
	repeating = $state.raw<Publication | null>(null);
	rescheduling = $state.raw<PostItem | null>(null);
	planning = $state.raw<PlannableDraft | null>(null);
	planOpen = $state(false);
	deleting = $state.raw<Publication | null>(null);
	deleteOpen = $state(false);
	/** Posts with a retry on its way to the server. */
	readonly retrying = new SvelteSet<string>();
	readonly #duplicating = new SvelteSet<string>();
	readonly #removing = new Set<string>();
	#view = 0;
	/** One key per post, so a second tap cannot make a second copy. */
	readonly #copyKeys = new Map<string, string>();
	readonly #onRetry: (post: PostItem) => void;

	readonly canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));
	readonly #settingsReady = $derived(
		workspaceCtx.settingsWorkspaceID === (workspaceCtx.currentWorkspace?.id ?? '')
	);
	readonly timeZone = $derived(
		this.#settingsReady ? workspaceCtx.settings.timezone || 'UTC' : 'UTC'
	);
	/** Dates need the workspace's own time zone, so they wait for its settings. */
	readonly canSchedule = $derived(this.canEdit && this.#settingsReady);

	constructor(onRetry: (post: PostItem) => void) {
		this.#onRetry = onRetry;
	}

	/** Drops open questions about posts of a workspace that is no longer shown. */
	reset() {
		this.#view++;
		this.deleting = null;
		this.planning = null;
		this.repeating = null;
		this.rescheduling = null;
		this.planOpen = false;
		this.deleteOpen = false;
	}

	#currentView(workspaceId: string) {
		const view = this.#view;
		const session = captureQueryMutationSession();
		return () =>
			view === this.#view &&
			workspaceId === workspaceCtx.currentWorkspace?.id &&
			queryMutationSessionIsCurrent(session);
	}

	canReschedule = ({ publication }: PostItem) =>
		this.canSchedule && publication.status === 'scheduled';

	/** The one list behind the "..." button and right-click. */
	menu(post: PostItem): ObjectMenuEntry[] {
		const { publication } = post;
		return publicationMenuEntries(publication, {
			canEdit: this.canEdit,
			onOpen: () => void goto(postPath(post.id)),
			onRepeat: () => (this.repeating = publication),
			onDuplicate: () =>
				void (publication.status === 'failed' ? this.editCopy(post) : this.#duplicate(publication)),
			duplicating: this.#duplicating.has(publication.id) || this.retrying.has(publication.id),
			onCopyLink: () => void copyPublicationLink(publication),
			onDelete: (event) => this.#requestDelete(event, publication),
			extra: this.#extras(post)
		});
	}

	#extras(post: PostItem): ObjectMenuEntry[] {
		const { publication } = post;
		const entries: ObjectMenuEntry[] = [];
		const add = (entry: Omit<Extract<ObjectMenuEntry, { kind: 'item' }>, 'kind'>) =>
			entries.push({ kind: 'item', ...entry });
		for (const destination of liveDestinations(post)) {
			const url = externalHref(destinationUrl(destination));
			if (!url) continue;
			add({
				id: `view-${destination.id}`,
				label: m.publication_view_on_platform({ platform: getPlatformName(destination.platform) }),
				icon: 'external-link',
				run: () => openExternal(url)
			});
		}
		if (this.canReschedule(post)) {
			add({
				id: 'reschedule',
				label: m.compose_reschedule(),
				icon: 'time',
				run: () => (this.rescheduling = post)
			});
			add({
				id: 'to-drafts',
				label: m.compose_move_to_drafts(),
				icon: 'file',
				run: () => void movePostToDrafts(publication, this.timeZone)
			});
		}
		if (this.canSchedule && publication.status === 'draft') {
			add({
				id: 'plan',
				label: m.calendar_plan_draft_action(),
				icon: 'calendar',
				run: () => this.#plan(publication)
			});
		}
		if (publication.status === 'failed') {
			add({
				id: 'report',
				label: m.activity_copy_report(),
				icon: 'copy',
				run: () => void copyReport(post)
			});
			if (this.canEdit) {
				add({
					id: 'dismiss',
					label: m.common_dismiss(),
					icon: 'eye-off',
					run: () => void dismissFailure(publication)
				});
			}
		}
		return entries;
	}

	/** Opens the date chooser for the draft someone worked on last. False when there is none. */
	async planNewestDraft(): Promise<boolean> {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (!workspaceId || !this.canSchedule) return true;
		const current = this.#currentView(workspaceId);
		try {
			// The list does not promise an order, so read a few and pick the newest here.
			const { items } = await queryClient.fetchQuery(
				activityPublicationsQueryOptions(queryAPI, workspaceId, 'draft', { limit: 10 })
			);
			if (!current()) return true;
			const [newest] = mostRecentlyUpdated(items, 1);
			if (newest) this.#plan(newest);
			return Boolean(newest);
		} catch (cause) {
			if (current()) showToast(toUserMessage(cause, m.activity_failed_posts()), 'error');
			return true;
		}
	}

	#plan(publication: Publication) {
		this.planning = {
			id: publication.id,
			workspaceId: publication.workspace_id,
			revision: publication.revision,
			title: publication.title.trim() || m.common_untitled_post(),
			scheduledAt: publication.scheduled_at ?? ''
		};
		this.planOpen = true;
	}

	#copyKey(id: string) {
		const key = this.#copyKeys.get(id) ?? crypto.randomUUID();
		this.#copyKeys.set(id, key);
		return key;
	}

	async #duplicate(publication: Publication) {
		if (this.#duplicating.has(publication.id)) return;
		const current = this.#currentView(publication.workspace_id);
		const session = captureQueryMutationSession();
		this.#duplicating.add(publication.id);
		try {
			const outcome = await duplicatePublicationAsDraft(publication, {
				idempotencyKey: this.#copyKey(publication.id),
				isCurrent: () => queryMutationSessionIsCurrent(session)
			});
			if (!current()) return;
			if (outcome.status === 'failed') showToast(outcome.message, 'error');
			if (outcome.status !== 'created') return;
			this.#copyKeys.delete(publication.id);
			showToast(m.publication_draft_created(), 'success', {
				actionLabel: m.common_open_draft(),
				onAction: () => {
					if (current()) void goto(postPath(outcome.draft.id));
				}
			});
		} finally {
			this.#duplicating.delete(publication.id);
		}
	}

	/** A post the network refused cannot succeed unchanged: opens its corrected draft. */
	async editCopy({ publication }: PostItem) {
		if (this.retrying.has(publication.id)) return;
		const current = this.#currentView(publication.workspace_id);
		const session = captureQueryMutationSession();
		this.retrying.add(publication.id);
		try {
			const outcome = await duplicatePublicationAsDraft(publication, {
				idempotencyKey: this.#copyKey(publication.id),
				isCurrent: () => queryMutationSessionIsCurrent(session),
				failureMessage: m.publication_edit_retry_failed()
			});
			if (!current()) return;
			if (outcome.status === 'failed') showToast(outcome.message, 'error');
			if (outcome.status === 'created') await goto(postPath(outcome.draft.id));
		} finally {
			this.retrying.delete(publication.id);
		}
	}

	async retry(post: PostItem, destinations: readonly Destination[]) {
		if (this.retrying.has(post.id)) return;
		const current = this.#currentView(post.publication.workspace_id);
		this.retrying.add(post.id);
		const sent = await retryDestinations(post.publication, destinations).finally(() =>
			this.retrying.delete(post.id)
		);
		if (!sent || !current()) return;
		this.#onRetry(post);
		showToast(m.activity_retry_queued(), 'success');
	}

	#requestDelete(event: MouseEvent, publication: Publication) {
		if (this.#removing.has(publication.id)) return;
		// Shift skips the question for drafts, as everywhere else.
		void requestDestructiveAction(
			{ shiftKey: event.shiftKey && publication.status === 'draft' },
			() => {
				this.deleting = publication;
				this.deleteOpen = true;
			},
			() => this.#remove(publication)
		);
	}

	/** The server keeps nothing of a deleted post, so this one asks first. */
	delete = async (): Promise<DestructiveActionOutcome> => {
		return this.deleting ? this.#remove(this.deleting) : { ok: false };
	};

	async #remove(target: Publication): Promise<DestructiveActionOutcome> {
		const current = this.#currentView(target.workspace_id);
		const kind = publicationDeleteKind(target, this.canEdit);
		if (!kind || !current() || this.#removing.has(target.id)) return { ok: false };
		this.#removing.add(target.id);
		try {
			await createComposerPublicationClient(target.workspace_id).delete(target.id, target.revision);
		} catch (cause) {
			return {
				ok: false,
				message: current() ? toUserMessage(cause, m.day_posts_delete_failed()) : undefined
			};
		} finally {
			this.#removing.delete(target.id);
		}
		if (!current()) return { ok: false };
		ui.invalidatePublications(
			{ workspaceId: target.workspace_id, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
		if (this.deleting === target) this.deleting = null;
		return {
			ok: true,
			successMessage: kind === 'remove' ? m.publication_remove_success() : m.common_post_deleted()
		};
	}
}

async function copyReport(post: PostItem) {
	const { created_at, scheduled_at } = post.publication;
	const report = buildDeliveryReport(
		{ id: post.id, created_at, scheduled_at, destinations: post.destinations },
		(destination) =>
			[
				destination.account?.display_name || getPlatformKey(destination.platform),
				destination.target_key
			]
				.filter(Boolean)
				.join(' · ')
	);
	try {
		await writeClipboardText(report);
		showToast(m.activity_report_copied(), 'success');
	} catch {
		showToast(m.activity_report_copy_failed(), 'error');
	}
}
