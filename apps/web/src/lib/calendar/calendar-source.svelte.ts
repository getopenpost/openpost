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
import { MoveHistory, type CalendarChange } from './move-history.ts';
import { announcePlan, planDraft } from './plan-draft.ts';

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
	/** What the keyboard can take back, in the order it happened. */
	readonly history = new MoveHistory();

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

	/** Moves a post, and keeps the way back for the message and the keyboard. */
	move(item: CalendarItem, at: string): void {
		const from = this.#find(item.id)?.scheduled_at;
		if (this.saving.has(item.id)) return;
		if (!from) return void this.#put(item, at);
		const change: CalendarChange = {
			settled: true,
			undo: () => this.#find(item.id)?.scheduled_at === at && this.#put(item, from),
			redo: () => this.#find(item.id)?.scheduled_at === from && this.#put(item, at)
		};
		change.settled = this.#put(item, at, () => this.history.undo(change));
		this.history.push(change);
	}

	/** Shows the new time at once and saves it behind; a rejected move goes back and says so. */
	async #put(item: CalendarItem, at: string, undo?: () => void): Promise<boolean> {
		const publication = this.#find(item.id);
		if (!publication || this.saving.has(item.id)) return false;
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
			if (!settleQueryMutationSession(session, response)) return false;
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
			if (!reconciled) return false;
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
			// The server keeps no milliseconds; the way back compares with what was asked for.
			this.publications = this.publications.map((current) =>
				current.id === item.id && sameInstant(current.scheduled_at, at)
					? { ...current, scheduled_at: at }
					: current
			);
			if (!shown) return true;
			this.#setSaving(item.id, false);
			showToast(
				m.calendar_moved({ date: this.#options.formatInstant(at) }),
				'neutral',
				undo
					? { id: 'calendar-move', actionLabel: m.common_undo(), onAction: undo }
					: { id: 'calendar-move' }
			);
			return true;
		} catch (cause) {
			this.#moves.delete(item.id);
			place(previousAt, at);
			if (queryMutationSessionIsCurrent(session) && this.#shows(item.id))
				showToast(toUserMessage(cause, m.calendar_reschedule_failed()), 'error');
			return false;
		} finally {
			this.#moves.delete(item.id);
			this.#setSaving(item.id, false);
		}
	}

	/** Gives a sidebar draft a tentative date. Its status never changes here. */
	async plan(draft: PlannableDraft, at: string): Promise<void> {
		const planned = await this.#date(draft, at);
		if (!planned) return;
		// The revision moves with every change, so ask for the latest one each time.
		let revision = planned.revision;
		const current = () => ({ revision: this.#find(draft.id)?.revision ?? revision });
		const change: CalendarChange = {
			settled: true,
			undo: async () => {
				if (draft.scheduledAt && Date.parse(draft.scheduledAt) <= Date.now()) return false;
				const back = await this.#date(
					{ ...draft, ...current(), scheduledAt: at },
					draft.scheduledAt
				);
				if (back) revision = back.revision;
				return Boolean(back);
			},
			redo: async () => {
				const again = await this.#date({ ...draft, ...current() }, at);
				if (again) revision = again.revision;
				return Boolean(again);
			}
		};
		this.history.push(change);
		announcePlan(draft, planned, at, this.#options.timeZone(), () => this.history.undo(change));
	}

	/** Shows a change to posts at once, before the list is read again. */
	show(changed: readonly Publication[]): void {
		for (const publication of changed)
			if (!this.#replace(publication)) this.publications = [...this.publications, publication];
	}

	async #date(draft: PlannableDraft, at: string): Promise<Publication | null> {
		const key = this.#options.key();
		this.#setSaving(draft.id, true);
		try {
			const planned = await planDraft(draft, at, this.#options.timeZone());
			if (planned && key === this.#options.key()) this.show([planned]);
			return planned;
		} catch (cause) {
			showToast(toUserMessage(cause, m.calendar_plan_draft_failed()), 'error');
			return null;
		} finally {
			this.#setSaving(draft.id, false);
		}
	}

	#find(id: string) {
		return this.publications.find((publication) => publication.id === id);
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

const sameInstant = (a: string | undefined, b: string) => Date.parse(a ?? '') === Date.parse(b);
