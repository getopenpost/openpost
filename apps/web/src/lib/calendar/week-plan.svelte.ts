import { parseDate, type CalendarDate } from '@internationalized/date';
import { z } from 'zod';
import {
	analyticsOverviewQueryOptions,
	openPostQueryKeys,
	schedulingPublicationsQueryOptions
} from '@openpost/query-catalog';
import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { workspaceScheduleToISO } from '#lib/components/compose/schedule-timezone.ts';
import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
import { toUserMessage } from '#lib/errors.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { publicationPreviewText } from '#lib/publication-preview.ts';
import { analyticsQueryAPI } from '#lib/query/analytics.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';
import { untrack } from 'svelte';
import { dayOfWeek } from './calendar-days.ts';
import { calendarItem, type CalendarItem, type Publication } from './calendar-item.ts';
import { createFreeTimes } from './free-times.svelte.ts';
import type { MoveHistory } from './move-history.ts';
import {
	MOST_PER_WEEK,
	newChoices,
	parsePace,
	parsePlan,
	problemGroups,
	type Pace,
	type PlanChoices
} from './plan-choices.ts';
import { planDraft } from './plan-draft.ts';
import { fits, pick, planTimes, planWeek, type PlanDraft, type PlanPost } from './plan-week.ts';
import { draftMissing } from './slot-drafts.ts';

/** The server takes this many posts in one request. */
const BATCH = 20;
/** Chosen drafts may need more than one week; an ordinary plan is one. */
const MOST_WEEKS = 4;
const SCOPE = 'plan';

export interface PlanOutcome {
	id: string;
	title: string;
	at: string;
	/** The planned date it had before, or nothing. */
	was: string;
	/** Why it stayed a draft. Empty when it was scheduled. */
	reason: string;
	/** False when not even its date could be saved. */
	saved: boolean;
}

interface WeekPlanOptions {
	workspaceId: () => string;
	owner: () => string;
	timeZone: () => string;
	enabled: () => boolean;
	drafts: () => readonly Publication[];
	draftsReady: () => boolean;
	accounts: () => readonly SocialAccount[];
	now: () => number;
	randomDelayMinutes: () => number;
	history: MoveHistory;
	reload: () => Promise<void>;
	/** Called around every change, so what is on screen can travel to its new place. */
	travel: (change: () => void) => void;
}

/**
 * Plan my week. Drafts get a place on free times, the person arranges them, and only then are they
 * scheduled. The arrangement itself is `planWeek`; this holds the choices and does the saving.
 */
export class WeekPlan {
	phase = $state<'off' | 'planning' | 'saving' | 'done'>('off');
	/** False while the times, the posts and the drafts are being looked up. */
	ready = $state(false);
	outcomes = $state.raw<PlanOutcome[]>([]);
	error = $state('');

	#options: WeekPlanOptions;
	#choices = $state.raw<PlanChoices>(newChoices());
	#start = $state('');
	/** What the server says about each draft, by post. It stays while a newer version is checked. */
	#checks = $state.raw<ReadonlyMap<string, { revision: number; error: string }>>(new Map());
	#checking = '';
	/** The plan was just started, so its size is still open. */
	#fresh = false;
	/** What was on screen when the saving began. */
	#frozen = $state.raw<CalendarItem[]>([]);
	/** What was scheduled stays in view until all of it is back. */
	undoing = $state(false);
	#checkFailed = $state(false);
	#batchId = '';
	#restored = '';

	#posts;
	#results;
	#free;

	constructor(options: WeekPlanOptions) {
		this.#options = options;
		const day = (offset: number) => parseDate(this.#start).add({ days: offset });
		this.#free = createFreeTimes(
			() => ({
				workspaceId: options.workspaceId(),
				from: this.#start,
				to: this.#start && day(this.#days.length - 1).toString(),
				enabled: this.active
			}),
			options.now
		);
		this.#posts = createQuery(() => ({
			...schedulingPublicationsQueryOptions(
				schedulingQueryAPI,
				options.workspaceId(),
				this.#start
					? {
							// A post just outside the plan still keeps its network busy.
							calendarFrom: day(-1).toDate(options.timeZone()).toISOString(),
							calendarBefore: day(this.#days.length + 1)
								.toDate(options.timeZone())
								.toISOString(),
							limit: 200,
							allPages: true
						}
					: {}
			),
			enabled: this.active && Boolean(options.workspaceId())
		}));
		this.#results = createInfiniteQuery(() => ({
			...analyticsOverviewQueryOptions(analyticsQueryAPI, options.workspaceId(), {
				days: 90,
				sort: 'visibility',
				limit: 1
			}),
			enabled: this.active && Boolean(options.workspaceId())
		}));

		$effect(() => {
			const key = options.enabled() ? this.#storageKey : '';
			if (!key || key === this.#restored) return;
			this.#restored = key;
			untrack(() => this.#restore());
		});
		$effect(() => {
			if (this.phase !== 'planning' || !options.draftsReady()) return;
			const stale = this.#candidates.filter(
				(draft) => this.#checks.get(draft.id)?.revision !== draft.revision
			);
			untrack(() => void this.#check(stale));
		});
		$effect(() => {
			if (this.phase === 'planning' && !this.ready && this.#loaded) untrack(() => this.#settle());
		});
		$effect(() => {
			const { phase } = this;
			const saved = JSON.stringify({ start: this.#start, choices: this.#choices });
			untrack(() => {
				if (this.#restored !== this.#storageKey) return;
				try {
					if (phase === 'planning') sessionStorage.setItem(this.#storageKey, saved);
					else if (phase !== 'saving') sessionStorage.removeItem(this.#storageKey);
				} catch {
					/* The plan still works without it. */
				}
			});
		});
	}

	get #storageKey() {
		return `openpost:plan-week:${this.#options.owner()}:${this.#options.workspaceId()}`;
	}
	get #paceKey() {
		return `openpost:create:week:${this.#options.owner()}:${this.#options.workspaceId()}`;
	}

	get active() {
		return this.phase !== 'off';
	}
	/** Ghosts can be moved only while planning. */
	get open() {
		return this.phase === 'planning';
	}
	get start(): CalendarDate | undefined {
		return this.#start ? parseDate(this.#start) : undefined;
	}
	get choices() {
		return this.#choices;
	}

	readonly #days = $derived.by(() => {
		if (!this.#start) return [];
		const first = parseDate(this.#start);
		const weeks = this.#choices.only.length ? MOST_WEEKS : 1;
		return Array.from({ length: weeks * 7 }, (_, index) => {
			const date = first.add({ days: index });
			return { key: date.toString(), weekday: dayOfWeek(date), week: Math.floor(index / 7) };
		});
	});

	/** Drafts with something to say and no date yet, or the ones someone picked. */
	readonly #candidates = $derived.by(() => {
		const { only } = this.#choices;
		return this.#options
			.drafts()
			.filter(
				(draft) =>
					draft.status === 'draft' &&
					// A draft someone picked brings its own date along.
					(!draft.scheduled_at || only.includes(draft.id)) &&
					draftMissing(draft) !== m.posts_no_words() &&
					(!only.length || only.includes(draft.id))
			)
			.toSorted(
				(a, b) =>
					only.indexOf(a.id) - only.indexOf(b.id) ||
					Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at)
			);
	});

	readonly #loaded = $derived.by(
		() =>
			this.#options.draftsReady() &&
			this.#free.ready &&
			!this.#posts.isPending &&
			!this.#results.isPending &&
			(this.#checkFailed || this.#candidates.every(({ id }) => this.#checks.has(id)))
	);

	problem(id: string): string {
		const draft = this.#candidates.find((candidate) => candidate.id === id);
		return (draft && draftMissing(draft)) || this.#checks.get(id)?.error || '';
	}

	readonly #taken = $derived.by((): PlanPost[] => {
		const accounts = this.#options.accounts();
		const { only } = this.#choices;
		return (this.#posts.data ?? []).flatMap((publication) => {
			if (publication.status === 'failed' || only.includes(publication.id)) return [];
			const item = calendarItem(publication, this.#context(accounts));
			return item
				? [
						{
							at: item.occursAt,
							day: item.dayKey,
							networks: item.platforms,
							series: seriesOf(publication)
						}
					]
				: [];
		});
	});

	readonly #drafts = $derived.by(() =>
		this.#candidates.map((draft): PlanDraft => ({
			id: draft.id,
			networks: [...new Set((draft.renditions ?? []).map(({ platform }) => platform))],
			series: seriesOf(draft),
			ready: !this.problem(draft.id)
		}))
	);

	/** What the workspace's own results say about hours, or nothing yet. */
	readonly #hours = $derived.by(() => this.#results.data?.pages[0]?.posting_times?.times ?? []);

	readonly #times = $derived.by(() => {
		const { days, skipped } = this.#choices;
		return planTimes({
			days: this.#days.filter(
				({ key, weekday }) => days.includes(weekday) && !skipped.includes(key)
			),
			slots: this.#free.on,
			hours: this.#hours,
			instant: (day, time) =>
				workspaceScheduleToISO(parseDate(day), time, this.#options.timeZone()),
			earliest: this.#options.now() + this.#options.randomDelayMinutes() * 60_000
		});
	});

	readonly plan = $derived.by(() =>
		this.phase === 'off' || this.phase === 'done' || !this.ready
			? { places: [], waiting: [] }
			: this.#arrange(this.#choices)
	);

	#arrange(choices: PlanChoices) {
		const timeZone = this.#options.timeZone();
		const kept = new Map(
			Object.entries(choices.kept).flatMap(([id, at]) => {
				const local = this.#dayOf(at, timeZone);
				return local && Date.parse(at) > this.#options.now()
					? [[id, { at, day: local }] as const]
					: [];
			})
		);
		return planWeek({
			drafts: this.#drafts.filter(({ id }) => !choices.out.includes(id)),
			times: this.#times,
			posts: this.#taken,
			kept,
			held: new Map(Object.entries(choices.held)),
			first: choices.first,
			perWeek: choices.perWeek,
			weeks: [...Map.groupBy(this.#days, ({ week }) => week).values()].map((week) =>
				week.map(({ key }) => key)
			),
			seed: choices.seed
		});
	}

	#dayOf(at: string, timeZone: string) {
		const date = new Date(at);
		return Number.isNaN(date.getTime())
			? ''
			: new Intl.DateTimeFormat('en-CA', {
					timeZone,
					year: 'numeric',
					month: '2-digit',
					day: '2-digit'
				}).format(date);
	}

	#context(accounts: readonly SocialAccount[]) {
		return {
			timeZone: this.#options.timeZone(),
			accounts,
			canEdit: true,
			requiresReview: false
		};
	}

	/** The proposed places, in the shape every calendar surface already draws and moves. */
	readonly ghosts = $derived.by((): CalendarItem[] => {
		if (this.phase === 'saving') return this.#frozen;
		const accounts = this.#options.accounts();
		return this.plan.places.flatMap(({ id, at, why }) => {
			const draft = this.#candidates.find((candidate) => candidate.id === id);
			const item = draft && calendarItem({ ...draft, scheduled_at: at }, this.#context(accounts));
			if (!item) return [];
			const kept = id in this.#choices.kept;
			return [
				{
					...item,
					key: `plan:${id}`,
					title: titleOf(draft),
					movable: this.open,
					plan: { why, kept, problem: this.problem(id), reason: this.#reason(why, at) }
				}
			];
		});
	});

	#reason(why: string, at: string) {
		if (why === 'yours') return m.plan_why_yours();
		if (why === 'slot') return m.plan_why_slot();
		const format = (options: Intl.DateTimeFormatOptions) =>
			new Intl.DateTimeFormat(getLocaleTag(), {
				...options,
				timeZone: this.#options.timeZone()
			}).format(new Date(at));
		const words = { day: format({ weekday: 'long' }), time: format({ hour: 'numeric' }) };
		return why === 'best' ? m.plan_why_best(words) : m.plan_why_good(words);
	}

	/** Drafts that are not on the calendar: no room for them, or taken off. */
	readonly waiting = $derived.by(() => {
		if (!this.ready) return [];
		const ids = [...this.plan.waiting, ...this.#choices.out];
		return this.#candidates
			.filter(({ id }) => ids.includes(id))
			.map((draft) => ({ id: draft.id, title: titleOf(draft), problem: this.problem(draft.id) }));
	});
	readonly problems = $derived(
		problemGroups(
			this.ghosts.map(({ id, title, plan }) => ({ id, title, problem: plan?.problem ?? '' }))
		)
	);
	readonly sendable = $derived(this.ghosts.filter(({ plan }) => !plan?.problem).length);
	readonly dayCount = $derived(new Set(this.ghosts.map(({ dayKey }) => dayKey)).size);
	readonly empty = $derived(this.ready && this.#candidates.length === 0);

	covers(day: string) {
		return this.#days.some(({ key }) => key === day);
	}
	/** The days being planned, in order. */
	get days(): readonly string[] {
		return this.#days.map(({ key }) => key);
	}
	allows(day: string, weekday: number) {
		return this.#choices.days.includes(weekday) && !this.#choices.skipped.includes(day);
	}

	/** Free times of a planned day that no ghost sits on, as "HH:MM". */
	freeOn(day: string): readonly string[] {
		if (!this.ready) return [];
		const taken = this.ghosts.filter(({ dayKey }) => dayKey === day).map(({ minutes }) => minutes);
		return this.#free
			.on(day)
			.filter((time) => !taken.includes(Number(time.slice(0, 2)) * 60 + Number(time.slice(3))));
	}

	/** The times one ghost can go to, the soonest first. */
	openTimes(id: string) {
		const draft = this.#drafts.find((candidate) => candidate.id === id);
		if (!draft) return [];
		const others = this.#others(id);
		return this.#times
			.filter((time) => fits(draft, time, others))
			.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
	}

	/** Where a ghost dropped on a whole day goes. */
	timeOn(id: string, day: string): string {
		const draft = this.#drafts.find((candidate) => candidate.id === id);
		return (
			(draft &&
				pick(
					draft,
					this.openTimes(id).filter((time) => time.day === day),
					this.#others(id),
					0
				)?.at) ??
			''
		);
	}

	#others(id: string): PlanPost[] {
		return [
			...this.#taken,
			...this.plan.places
				.filter((place) => place.id !== id)
				.map(({ id: other, at, day }) => {
					const draft = this.#drafts.find((candidate) => candidate.id === other);
					return { at, day, networks: draft?.networks ?? [], series: draft?.series ?? '' };
				})
		];
	}

	begin(first: CalendarDate, only: readonly string[] = []) {
		const pace = parsePace(this.#read(localStorage, this.#paceKey));
		this.#options.history.forget(SCOPE);
		this.#start = first.toString();
		this.#choices = { ...newChoices(), days: pace.days, perWeek: pace.goal, only: [...only] };
		this.outcomes = [];
		this.error = '';
		this.#batchId = '';
		this.phase = 'planning';
		this.#fresh = true;
		this.ready = false;
	}

	cancel() {
		this.#options.history.forget(SCOPE);
		this.phase = 'off';
		this.#start = '';
		this.outcomes = [];
		this.error = '';
	}

	#change(next: Partial<PlanChoices>) {
		if (!this.open) return;
		const before = this.#choices;
		// One change moves one post: the others keep the place they have.
		const held = Object.fromEntries(this.plan.places.map(({ id, at }) => [id, at]));
		const after = { ...before, held, ...next };
		const show = (choices: PlanChoices) => {
			if (!this.open) return false;
			this.#options.travel(() => (this.#choices = choices));
			this.#batchId = '';
			this.error = '';
			return true;
		};
		show(after);
		this.#options.history.push({
			settled: true,
			scope: SCOPE,
			undo: () => show(before),
			redo: () => show(after)
		});
	}

	place(id: string, at: string) {
		const { kept, out, only } = this.#choices;
		this.#change({
			kept: { ...kept, [id]: at },
			out: out.filter((other) => other !== id),
			only: only.length && !only.includes(id) ? [...only, id] : only
		});
	}
	/** Holds a ghost where it is, or lets the plan move it again. */
	toggleKept(id: string) {
		const { [id]: at, ...rest } = this.#choices.kept;
		if (at) return this.#change({ kept: rest });
		const place = this.plan.places.find((candidate) => candidate.id === id);
		if (place) this.#change({ kept: { ...rest, [id]: place.at } });
	}
	leaveOut(id: string) {
		const { kept: held, out, only, perWeek } = this.#choices;
		const { [id]: _, ...kept } = held;
		this.#change({
			kept,
			out: [...out, id],
			// The week gets one post less, rather than another draft in its place.
			perWeek: only.length ? perWeek : Math.max(0, perWeek - 1)
		});
	}
	/** Brings a waiting draft onto the calendar, making room for it when the week is full. */
	bringBack(id: string) {
		const { out, first, perWeek } = this.#choices;
		const next = {
			...this.#choices,
			out: out.filter((other) => other !== id),
			first: [...first.filter((other) => other !== id), id]
		};
		const shown = this.plan.places.length;
		const full = this.#arrange(next).places.length <= shown;
		this.#change({ ...next, perWeek: full ? Math.min(MOST_PER_WEEK, perWeek + 1) : perWeek });
	}
	shuffle() {
		const look = (choices: PlanChoices) =>
			this.#arrange(choices)
				.places.map(({ id, at }) => id + at)
				.join();
		const now = look(this.#choices);
		let { seed } = this.#choices;
		// Few drafts and times leave few arrangements, and the same one again looks broken.
		for (let tries = 0; tries < 12; tries++) {
			seed++;
			if (look({ ...this.#choices, held: {}, seed }) !== now) break;
		}
		this.#change({ seed, held: {} });
	}
	setPerWeek(perWeek: number) {
		const next = Math.min(MOST_PER_WEEK, Math.max(1, perWeek));
		if (next === this.#choices.perWeek) return;
		this.#change({ perWeek: next });
		this.#savePace({ days: this.#choices.days, goal: next });
	}
	toggleWeekday(weekday: number) {
		const { days, perWeek } = this.#choices;
		const next = days.includes(weekday)
			? days.filter((day) => day !== weekday)
			: [...days, weekday].sort();
		// A week needs a day.
		if (!next.length) return;
		this.#change({ days: next });
		this.#savePace({ days: next, goal: perWeek });
	}
	toggleDay(day: string) {
		const { skipped } = this.#choices;
		this.#change({
			skipped: skipped.includes(day) ? skipped.filter((other) => other !== day) : [...skipped, day]
		});
	}

	/** Schedules what can go out. What cannot keeps its day as a planned draft, with the reason. */
	async schedule(record = true): Promise<boolean> {
		if (!this.open || !this.ghosts.length) return false;
		const options = this.#options;
		const workspaceId = options.workspaceId();
		const session = captureQueryMutationSession();
		const isCurrent = () =>
			queryMutationSessionIsCurrent(session) && workspaceId === options.workspaceId();
		const choices = this.#choices;
		const start = this.#start;
		const jobs = this.ghosts.map((ghost) => ({
			id: ghost.id,
			title: ghost.title,
			at: ghost.occursAt,
			problem: ghost.plan?.problem ?? '',
			revision: this.#candidates.find(({ id }) => id === ghost.id)?.revision ?? 0,
			was: this.#candidates.find(({ id }) => id === ghost.id)?.scheduled_at ?? ''
		}));
		this.#frozen = this.ghosts.map((ghost) => ({ ...ghost, movable: false }));
		this.phase = 'saving';
		this.error = '';
		this.#batchId ||= crypto.randomUUID();
		const reasons = new Map(jobs.flatMap(({ id, problem }) => (problem ? [[id, problem]] : [])));
		const scheduled = new Set<string>();
		let failure = '';
		try {
			const sendable = jobs.filter(({ problem }) => !problem);
			for (let from = 0; from < sendable.length; from += BATCH) {
				const { data, error } = await client.POST('/publications/batch-schedule/confirm', {
					body: {
						workspace_id: workspaceId,
						batch_id: this.#batchId,
						items: sendable.slice(from, from + BATCH).map(({ id, revision, at }) => ({
							publication_id: id,
							expected_revision: revision,
							scheduled_at: at,
							preserved: false
						}))
					}
				});
				if (!isCurrent()) return false;
				if (error || !data) throw error ?? new Error(m.plan_failed());
				for (const { publication_id: id, state, error: reason } of data)
					if (state === 'scheduled') scheduled.add(id);
					else reasons.set(id, reason || m.calendar_schedule_draft_failed());
			}
		} catch (cause) {
			if (!isCurrent()) return false;
			failure = toUserMessage(cause, m.plan_failed());
		}
		// Nothing was answered: the plan stays as it is, and the same request can be sent again.
		if (failure && !scheduled.size) {
			this.phase = 'planning';
			this.error = failure;
			return false;
		}
		const unsaved = new Set<string>();
		for (const job of jobs.filter(({ id }) => !scheduled.has(id))) {
			if (!reasons.has(job.id)) reasons.set(job.id, failure || m.plan_failed());
			try {
				const planned = await planDraft(
					{ ...job, workspaceId, scheduledAt: job.was },
					job.at,
					options.timeZone()
				);
				if (!planned) return false;
			} catch {
				unsaved.add(job.id);
			}
		}
		await this.#refresh(workspaceId);
		if (!isCurrent()) return false;
		this.outcomes = jobs.map(({ id, title, at, was }) => ({
			id,
			title,
			at,
			was,
			reason: scheduled.has(id) ? '' : (reasons.get(id) ?? ''),
			saved: !unsaved.has(id)
		}));
		this.phase = 'done';
		options.history.forget(SCOPE);
		if (!record) return true;
		const { outcomes } = this;
		this.takeBack = {
			settled: true as const,
			undo: () => this.#takeBack(outcomes, start, choices),
			redo: () => this.schedule(false)
		};
		options.history.push(this.takeBack);
		return true;
	}
	/** The way back from the last scheduling, for the button and the keyboard. */
	takeBack: { settled: true; undo: () => Promise<boolean>; redo: () => Promise<boolean> } | null =
		null;

	undoSchedule() {
		if (this.takeBack) this.#options.history.undo(this.takeBack);
	}

	/** Every post is a draft without a date again, and the plan is back as it was. */
	async #takeBack(outcomes: readonly PlanOutcome[], start: string, choices: PlanChoices) {
		const workspaceId = this.#options.workspaceId();
		const session = captureQueryMutationSession();
		this.undoing = true;
		const failed: string[] = [];
		const publications = createComposerPublicationClient(workspaceId);
		for (const { id, title, reason, saved, was } of outcomes) {
			if (!saved) continue;
			try {
				const { data, error } = await client.GET('/publications/{id}', {
					params: { path: { id } }
				});
				if (error || !data) throw error ?? new Error(m.posts_undo_failed());
				let { revision } = data;
				let scheduledAt = data.scheduled_at ?? '';
				if (!reason) {
					// The server takes the date off with the schedule.
					revision = (await publications.cancel(id, revision)).revision ?? revision;
					scheduledAt = '';
				}
				if (scheduledAt !== was)
					await planDraft(
						{ id, workspaceId, revision, title, scheduledAt },
						was,
						this.#options.timeZone()
					);
			} catch {
				failed.push(title);
			}
		}
		const isCurrent = () =>
			queryMutationSessionIsCurrent(session) && workspaceId === this.#options.workspaceId();
		if (isCurrent()) await this.#refresh(workspaceId);
		this.undoing = false;
		if (!isCurrent()) return false;
		if (failed.length) showToast(m.plan_undo_failed({ count: failed.length }), 'error');
		this.outcomes = [];
		this.#start = start;
		this.#choices = choices;
		this.#batchId = '';
		this.phase = 'planning';
		return true;
	}

	async #refresh(workspaceId: string) {
		await queryClient.invalidateQueries({
			queryKey: openPostQueryKeys.publications.list(workspaceId)
		});
		// The posts take the place of their ghosts, so they have to be there first.
		await this.#options.reload();
		ui.invalidatePublications(
			{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
	}

	/** Asks the server what each draft still needs, before anything is promised. */
	async #check(stale: readonly Publication[]) {
		const key = stale.map(({ id, revision }) => `${id}:${revision}`).join();
		if (!key || key === this.#checking) return;
		this.#checking = key;
		const workspaceId = this.#options.workspaceId();
		const session = captureQueryMutationSession();
		const today = this.start ?? parseDate(this.#start);
		try {
			const pages = Array.from({ length: Math.ceil(stale.length / BATCH) }, (_, page) =>
				stale.slice(page * BATCH, (page + 1) * BATCH)
			);
			const found = await Promise.all(
				pages.map(async (posts) => {
					const { data, error } = await client.POST('/publications/batch-schedule/preview', {
						// The dates here are thrown away. An odd minute keeps clear of real posts.
						body: {
							workspace_id: workspaceId,
							publication_ids: posts.map(({ id }) => id),
							start_date: today.add({ days: 1 }).toString(),
							end_date: today.add({ days: 90 }).toString(),
							hour: 3,
							minute: 7,
							interval_days: 1,
							use_slots: false
						}
					});
					if (error || !data) throw error ?? new Error(m.plan_failed());
					return data.items ?? [];
				})
			);
			if (key !== this.#checking || !queryMutationSessionIsCurrent(session)) return;
			this.#checks = new Map([
				...this.#checks,
				...found
					.flat()
					.map(
						(item) =>
							[
								item.publication_id,
								{ revision: item.expected_revision, error: sentence(item.error ?? '') }
							] as const
					)
			]);
		} catch {
			// The same checks run again when the posts are scheduled.
			if (key === this.#checking) this.#checkFailed = true;
		}
	}

	/** Shows the plan once everything it depends on has arrived. */
	#settle() {
		let choices = this.#choices;
		const days = new Set(this.#days.slice(0, 7).map(({ key }) => key));
		const booked = this.#taken.filter(({ day }) => days.has(day)).length;
		// A week that already meets the pace would make the button look broken.
		if (this.#fresh && booked >= choices.perWeek)
			choices = {
				...choices,
				perWeek: Math.min(
					MOST_PER_WEEK,
					booked + Math.max(1, Math.min(choices.perWeek, this.#candidates.length))
				)
			};
		// Drafts someone picked keep the dates they came with.
		if (this.#fresh)
			for (const { id, scheduled_at: at } of this.#candidates)
				if (at) choices = { ...choices, kept: { ...choices.kept, [id]: at } };
		this.#fresh = false;
		this.#options.travel(() => {
			this.#choices = choices;
			this.ready = true;
		});
	}

	#savePace(pace: Pace) {
		try {
			localStorage.setItem(this.#paceKey, JSON.stringify(pace));
		} catch {
			/* The choice still applies to this plan. */
		}
	}

	#read(storage: Storage, key: string) {
		try {
			return storage.getItem(key);
		} catch {
			return null;
		}
	}

	/** A plan survives a visit to a post that needs something. */
	#restore() {
		this.phase = 'off';
		const saved = parsePlan(this.#read(sessionStorage, this.#storageKey));
		if (!saved) return;
		const today = this.#dayOf(
			new Date(this.#options.now()).toISOString(),
			this.#options.timeZone()
		);
		this.#start = saved.start < today ? today : saved.start;
		this.#choices = saved.choices;
		this.#fresh = false;
		this.ready = false;
		this.phase = 'planning';
	}
}

const seriesSchema = z.object({ build_id: z.string() });
const titleOf = (draft: Publication) =>
	draft.title || publicationPreviewText(draft).slice(0, 160) || m.common_untitled_post();

function seriesOf({ metadata }: Publication): string {
	return seriesSchema.safeParse(metadata?.series).data?.build_id ?? '';
}

const sentence = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);
