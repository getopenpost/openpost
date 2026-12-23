import {
	openPostQueryKeys,
	schedulingPublicationsQueryOptions,
	seedPublicationDetail
} from '@openpost/query-catalog';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { loadWorkspaceAccounts } from '#lib/api/performance-cache.ts';
import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	activityBucketForStatus,
	publicationInvalidationForWorkspace
} from '#lib/publication-invalidation.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { WorkspaceContextError, workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { showToast } from '#lib/toast.ts';
import { untrack } from 'svelte';
import type { CalendarItem, Publication } from './calendar-item.ts';
import type { calendarRequestRange } from './calendar-range.ts';
import type { PlannableDraft } from './draft-plan.ts';
import { planDraft } from './plan-draft.ts';

type Range = ReturnType<typeof calendarRequestRange>;

interface CalendarSourceOptions {
	range: () => Range;
	workspaceIds: () => string[];
	/** Changes whenever other posts are needed. */
	key: () => string;
	timeZone: () => string;
	formatInstant: (at: string) => string;
}

/** Posts and accounts for the dates on screen, and the changes the calendar makes to them. */
export class CalendarSource {
	publications = $state.raw<Publication[]>([]);
	accounts = $state.raw<Record<string, SocialAccount[]>>({});
	loading = $state(true);
	error = $state('');
	/** Posts with a change on its way to the server. */
	saving = $state.raw<ReadonlySet<string>>(new Set());

	#options: CalendarSourceOptions;
	#loadedKey = $state('');
	#request = 0;
	#handledInvalidation = 0;
	/** Where posts were just put. A list read before the save must not move them back. */
	#moves = new Map<string, string>();

	constructor(options: CalendarSourceOptions) {
		this.#options = options;
		$effect(() => {
			options.key();
			untrack(() => void this.load());
		});
		$effect(() => {
			const batch = ui.publicationInvalidations;
			if (batch.revision === 0 || batch.revision === this.#handledInvalidation) return;
			this.#handledInvalidation = batch.revision;
			untrack(() => {
				const range = options.range();
				const stale = options.workspaceIds().some((workspaceId) => {
					const invalidation = publicationInvalidationForWorkspace(batch, workspaceId);
					if (!invalidation?.scopes.includes('calendar')) return false;
					return (
						invalidation.dateKeys.length === 0 ||
						invalidation.dateKeys.some((key) => key >= range.firstKey && key <= range.lastKey)
					);
				});
				if (stale) void this.load(true);
			});
		});
	}

	get ready() {
		return this.#loadedKey === this.#options.key();
	}

	async load(force = false): Promise<void> {
		const request = ++this.#request;
		const key = this.#options.key();
		const show = (publications: Publication[], accounts: Record<string, SocialAccount[]>) => {
			this.publications = publications.map((publication) => {
				const at = this.#moves.get(publication.id);
				return at ? { ...publication, scheduled_at: at } : publication;
			});
			this.accounts = accounts;
			this.#loadedKey = key;
		};
		this.loading = true;
		this.error = '';
		try {
			if (workspaceCtx.workspaces.length === 0 && !workspaceCtx.loading)
				await workspaceCtx.initialize();
			const workspaceIds = this.#options.workspaceIds();
			if (request !== this.#request) return;
			if (workspaceIds.length === 0) return show([], {});

			const range = this.#options.range();
			const options = workspaceIds.map((id) =>
				schedulingPublicationsQueryOptions(schedulingQueryAPI, id, {
					calendarFrom: range.from,
					calendarBefore: range.before,
					limit: 200,
					allPages: true
				})
			);
			const cachedPosts = options.flatMap((option) => {
				const posts = queryClient.getQueryData<Publication[]>(option.queryKey);
				return posts ? [posts] : [];
			});
			const cachedAccounts = workspaceIds.flatMap((id) => {
				const accounts = queryClient.getQueryData<SocialAccount[]>(openPostQueryKeys.accounts(id));
				return accounts ? [[id, accounts] as const] : [];
			});
			// A forced load follows a change, so what is on screen is newer than the cache.
			if (
				!force &&
				cachedPosts.length === workspaceIds.length &&
				cachedAccounts.length === workspaceIds.length
			)
				show(cachedPosts.flat(), Object.fromEntries(cachedAccounts));

			const [posts, accounts] = await Promise.all([
				Promise.all(
					options.map(async (option) => {
						if (force)
							await queryClient.invalidateQueries({
								queryKey: option.queryKey,
								exact: true,
								refetchType: 'none'
							});
						return queryClient.query(option);
					})
				),
				Promise.all(
					workspaceIds.map(async (id) => [id, await loadWorkspaceAccounts(id, force)] as const)
				)
			]);
			if (request === this.#request) show(posts.flat(), Object.fromEntries(accounts));
		} catch (cause) {
			if (request !== this.#request) return;
			this.error =
				cause instanceof WorkspaceContextError
					? m.calendar_failed_load()
					: toUserMessage(cause, m.calendar_failed_load());
		} finally {
			if (request === this.#request) this.loading = false;
		}
	}

	/** Moves a post at once and saves it behind; a rejected move goes back and says so. */
	async move(item: CalendarItem, at: string, undoable = true): Promise<void> {
		const publication = this.publications.find((candidate) => candidate.id === item.id);
		if (!publication || this.saving.has(item.id)) return;
		const previousAt = publication.scheduled_at;
		const session = captureQueryMutationSession();
		const place = (scheduledAt: string | undefined, from: string | undefined) => {
			this.publications = this.publications.map((candidate) =>
				candidate.id === item.id && candidate.scheduled_at === from
					? { ...candidate, scheduled_at: scheduledAt }
					: candidate
			);
		};
		const draft = item.state === 'draft';
		this.#setSaving(item.id, true);
		this.#moves.set(item.id, at);
		place(at, previousAt);
		try {
			const { data, error, response } = await client.PUT('/publications/{id}', {
				params: { path: { id: item.id } },
				body: {
					expected_revision: publication.revision,
					title: publication.title,
					content_profile: publication.content_profile,
					source_text: publication.source_text,
					source_url: publication.source_url ?? '',
					goal: publication.goal ?? '',
					audience: publication.audience ?? '',
					metadata: publication.metadata ?? {},
					scheduled_at: at
				}
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (error || !data) throw new Error(error?.detail || m.calendar_reschedule_failed());
			const reconciled = await reconcileQueryMutation(queryClient, session, {
				reconcile: () => seedPublicationDetail(queryClient, data, item.workspaceId),
				invalidate: [
					{
						queryKey: openPostQueryKeys.publications.list(item.workspaceId),
						refetchType: draft ? 'active' : 'none'
					}
				]
			});
			if (!reconciled) return;
			this.#moves.delete(item.id);
			const shown = this.#replace(data);
			const timeZone = this.#options.timeZone();
			ui.triggerRefresh({
				workspaceId: item.workspaceId,
				scopes: draft ? ['drafts', 'calendar'] : ['activity', 'calendar'],
				dateKeys: [item.occursAt, at].flatMap(
					(value) => workspaceDateKeyFromISO(value, timeZone) ?? []
				),
				activities: draft ? [] : [activityBucketForStatus(item.status, item.occursAt)]
			});
			if (!shown) return;
			this.#setSaving(item.id, false);
			const canUndo = undoable && previousAt;
			showToast(
				m.calendar_moved({ date: this.#options.formatInstant(at) }),
				'neutral',
				canUndo
					? {
							id: 'calendar-move',
							actionLabel: m.common_undo(),
							onAction: () => void this.move(item, previousAt, false)
						}
					: { id: 'calendar-move' }
			);
		} catch (cause) {
			this.#moves.delete(item.id);
			place(previousAt, at);
			if (queryMutationSessionIsCurrent(session) && this.#shows(item.id))
				showToast(toUserMessage(cause, m.calendar_reschedule_failed()), 'error');
		} finally {
			this.#moves.delete(item.id);
			this.#setSaving(item.id, false);
		}
	}

	/** Gives a sidebar draft a tentative date. Its status never changes here. */
	async plan(draft: PlannableDraft, at: string): Promise<void> {
		const key = this.#options.key();
		this.#setSaving(draft.id, true);
		try {
			const planned = await planDraft(draft, at, this.#options.timeZone());
			if (!planned) return;
			if (key === this.#options.key() && !this.#replace(planned))
				this.publications = [...this.publications, planned];
			showToast(
				m.calendar_draft_planned({
					title: draft.title,
					date: this.#options.formatInstant(at)
				}),
				'neutral',
				{ id: 'calendar-move' }
			);
		} catch (cause) {
			showToast(toUserMessage(cause, m.calendar_plan_draft_failed()), 'error');
		} finally {
			this.#setSaving(draft.id, false);
		}
	}

	#shows(id: string) {
		return this.publications.some((publication) => publication.id === id);
	}

	#replace(next: Publication): boolean {
		if (!this.#shows(next.id)) return false;
		this.publications = this.publications.map((current) =>
			current.id === next.id ? next : current
		);
		return true;
	}

	#setSaving(id: string, saving: boolean) {
		const next = new Set(this.saving);
		if (saving) next.add(id);
		else next.delete(id);
		this.saving = next;
	}
}
