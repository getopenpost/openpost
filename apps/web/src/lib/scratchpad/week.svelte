<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { schedulingPublicationsQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { publicationCalendarOccurrence } from '#lib/publication-calendar.ts';
	import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { today, parseDate } from '@internationalized/date';
	import type { ScratchpadItem } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { untrack } from 'svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { moveNotes, saveNote, type DayChange } from './client.ts';
	import type { createCollection } from './collection.svelte.ts';
	import {
		weekDates,
		weekday,
		proposeDates,
		planCandidates,
		splitCapture,
		parseWeekPreferences,
		type Proposal,
		type WeekPreferences
	} from './plan.ts';
	import WeekPreferencesMenu from './week-preferences.svelte';

	let {
		workspaceId,
		active,
		notes: tentativeNotes,
		title,
		selecting = $bindable(),
		linkDraft,
		drafts: standaloneDrafts = []
	}: {
		workspaceId: string;
		active: boolean;
		notes: ScratchpadItem[];
		title: (item: ScratchpadItem) => string;
		selecting?: { id: string; label: string; publication?: boolean };
		linkDraft: (id: string, date: string) => Promise<ScratchpadItem | undefined>;
		drafts?: ReturnType<typeof createCollection>['drafts'];
	} = $props();
	let page = $state<number>();
	let day = $state('');
	let text = $state('');
	let hover = $state('');
	let busy = $state(false);
	let error = $state('');
	let proposal = $state.raw<Proposal[]>();
	// Keep the revision returned by each write. Undo must never adopt a newer edit.
	let undo = $state.raw<DayChange[]>();
	// Planning preferences belong to this person in this workspace and stay on this device.
	const preferencesKey =
		'openpost:create:week:' + untrack(() => `${$auth.user?.id ?? ''}:${workspaceId}`);
	let preferences = $state.raw<WeekPreferences>(parseWeekPreferences(readPreferences()));
	function readPreferences() {
		try {
			return localStorage.getItem(preferencesKey);
		} catch {
			return null;
		}
	}
	function choosePreferences(next: WeekPreferences) {
		preferences = next;
		try {
			localStorage.setItem(preferencesKey, JSON.stringify(next));
		} catch {
			/* Preferences are optional. */
		}
	}
	let weekRoot: HTMLElement;
	const zone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const now = $derived(today(zone).toString());
	// After the last posting day, open the coming week, with Today still one tap away.
	const start = $derived(workspaceCtx.weekStartsOn);
	const offset = $derived(
		page ??
			(weekDates(now, 0, start).some(
				(d) => d.toString() >= now && preferences.days.includes(weekday(d.toString()))
			)
				? 0
				: 1)
	);
	const dates = $derived(weekDates(now, offset, start));
	const calendar = createQuery(() => ({
		...schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, {
			calendarFrom: dates[0].toDate(zone).toISOString(),
			calendarBefore: dates[6].add({ days: 1 }).toDate(zone).toISOString(),
			limit: 200,
			allPages: true
		}),
		enabled: active && Boolean(workspaceId)
	}));
	const commitments = $derived(
		(calendar.data ?? []).flatMap((post) => {
			const at = publicationCalendarOccurrence(post);
			const date = at && workspaceDateKeyFromISO(at, zone);
			return date
				? [
						{
							date,
							id: post.id,
							label: post.source_text.trim() || post.title.trim() || m.common_untitled_post(),
							status: post.status
						}
					]
				: [];
		})
	);
	// A schedule can appear while the draft list still holds the old tentative date.
	const fixed = $derived(new Set(commitments.map((c) => c.id)));
	const notes = $derived(
		tentativeNotes.filter((note) => !note.publication_id || !fixed.has(note.publication_id))
	);
	const drafts = $derived(standaloneDrafts.filter((draft) => !fixed.has(draft.id)));
	const dateLabel = (
		date: string,
		options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
	) =>
		new Intl.DateTimeFormat(getLocaleTag(), { ...options, timeZone: 'UTC' }).format(
			parseDate(date).toDate('UTC')
		);
	const find = (id: string) => notes.find((n) => n.id === id);
	const findDraft = (id: string) => drafts.find((d) => d.id === id);
	const draftTitle = (post: NonNullable<ReturnType<typeof findDraft>>) =>
		post.source_text.trim() || post.title.trim() || m.common_untitled_post();
	function proposalTitle(choice: Proposal) {
		const post = choice.draft ? findDraft(choice.id) : undefined;
		if (post) return draftTitle(post);
		const n = choice.draft ? undefined : find(choice.id);
		return n ? title(n) : '';
	}
	const weekdayOptions = $derived(
		dates.map((d) => ({
			value: weekday(d.toString()),
			label: dateLabel(d.toString(), { weekday: 'narrow' }),
			name: dateLabel(d.toString(), { weekday: 'long' })
		}))
	);
	const booked = $derived(
		commitments.length + dates.reduce((sum, d) => sum + planned(d.toString()).length, 0)
	);
	let partialUndo: DayChange[] = [];
	function propose() {
		proposal = proposeDates({
			notes,
			candidates: planCandidates(notes, drafts),
			dates: dates.map((d) => d.toString()),
			today: now,
			scheduled: commitments.map((c) => c.date),
			preferences
		});
	}
	// A proposal is only kept as it was shown. Anything changed elsewhere is left for review.
	function isStale(choice: Proposal) {
		if (choice.draft)
			return !findDraft(choice.id) || notes.some((n) => n.publication_id === choice.id);
		const n = find(choice.id);
		return !n || n.revision !== choice.expected_revision || Boolean(n.planned_date);
	}
	async function keep(changes: Proposal[]) {
		if (busy) return;
		const stale = changes.filter(isStale);
		if (stale.length) {
			proposal = changes.filter((c) => !stale.includes(c));
			error = m.create_week_changed();
			return;
		}
		busy = true;
		error = '';
		const previous = new Map(notes.map((n) => [n.id, n.planned_date]));
		const landed = [...partialUndo];
		let left = changes;
		try {
			const moves = changes.flatMap((c) =>
				c.draft
					? []
					: [
							{
								id: c.id,
								planned_date: c.planned_date,
								expected_revision: c.expected_revision ?? 0
							}
						]
			);
			if (moves.length) {
				const items = await moveNotes(workspaceId, moves);
				landed.push(
					...items.map((n) => ({
						id: n.id,
						expected_revision: n.revision,
						planned_date: previous.get(n.id) ?? ''
					}))
				);
				left = left.filter((c) => c.draft);
			}
			for (const c of changes.filter((c) => c.draft)) {
				const linked = await linkDraft(c.id, c.planned_date);
				if (!linked) throw new Error(m.scratchpad_failed());
				landed.push({ id: linked.id, expected_revision: linked.revision, planned_date: '' });
				left = left.filter((x) => x !== c);
			}
			undo = landed;
			reset();
			selecting = undefined;
			showToast(m.scratchpad_planned(), 'success');
		} catch (cause) {
			const partial = landed.length > 0;
			if (partial) {
				partialUndo = landed;
				undo = landed;
			}
			proposal = left;
			error = partial ? m.create_week_partial() : toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
	function revert(changes: DayChange[]) {
		return perform(async () => {
			if (changes.length) await moveNotes(workspaceId, changes);
			undo = undefined;
		});
	}
	const planned = (date: string) => notes.filter((n) => n.planned_date === date);
	function reset() {
		partialUndo = [];
		day = '';
		proposal = undefined;
		error = '';
		text = '';
	}
	$effect(() => {
		if (selecting) {
			reset();
			weekRoot?.scrollIntoView({ block: 'nearest' });
			weekRoot
				?.querySelector<HTMLButtonElement>('[data-scratch-day]')
				?.focus({ preventScroll: true });
		}
	});
	function navigate(amount: number) {
		page = amount === 0 ? 0 : offset + amount;
		reset();
	}
	async function perform(task: () => Promise<void>) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await task();
			reset();
			selecting = undefined;
		} catch (cause) {
			error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
	function commit(changes: DayChange[]) {
		const previous = new Map(notes.map((n) => [n.id, n.planned_date]));
		return perform(async () => {
			const items = await moveNotes(workspaceId, changes);
			undo = items.map((n) => ({
				id: n.id,
				expected_revision: n.revision,
				planned_date: previous.get(n.id) ?? ''
			}));
			const date = changes.length === 1 ? changes[0].planned_date : undefined;
			showToast(
				date === undefined
					? m.scratchpad_planned()
					: date
						? m.scratchpad_single_plan({ date: dateLabel(date) })
						: m.scratchpad_date_removed(),
				'success'
			);
		});
	}
	function choose(date: string, selected = selecting) {
		if (!selected) {
			reset();
			day = date;
			return;
		}
		if (selected.publication) {
			void perform(async () => {
				const linked = await linkDraft(selected.id, date);
				if (!linked) throw new Error(m.scratchpad_failed());
				undo = [{ id: linked.id, expected_revision: linked.revision, planned_date: '' }];
			});
			return;
		}
		const note = find(selected.id);
		if (note) void commit([{ id: note.id, expected_revision: note.revision, planned_date: date }]);
	}
	function drop(event: DragEvent, date: string) {
		hover = '';
		const id = event.dataTransfer?.getData('application/x-openpost-note');
		if (id && find(id)) {
			event.preventDefault();
			choose(date, { id, label: '' });
		}
	}
	function jump(id: string) {
		document.getElementById('scratch-' + id)?.focus();
	}
</script>

<section bind:this={weekRoot} class="grid min-w-0 gap-2" aria-label={m.scratchpad_plan_week()}>
	<div class="flex flex-wrap items-center justify-between gap-1">
		<div class="flex items-center gap-0.5">
			<Button
				size="icon-sm"
				variant="ghost"
				aria-label={m.calendar_previous_week()}
				onclick={() => navigate(-1)}><ThemeIcon role="chevron-left" class="size-4" /></Button
			>
			<strong class="text-sm"
				>{dateLabel(dates[0].toString())} – {dateLabel(dates[6].toString())}</strong
			>
			<Button
				size="icon-sm"
				variant="ghost"
				aria-label={m.calendar_next_week()}
				onclick={() => navigate(1)}><ThemeIcon role="chevron-right" class="size-4" /></Button
			>
			{#if offset}<Button size="sm" variant="ghost" onclick={() => navigate(0)}
					>{m.common_today()}</Button
				>{/if}
		</div>
		<div class="flex items-center gap-1">
			{#if undo && !selecting && !proposal}<Button
					variant="ghost"
					size="sm"
					disabled={busy}
					onclick={() => undo && revert(undo)}>{m.scratchpad_undo()}</Button
				>{/if}
			{#if selecting || proposal || day}<Button
					variant="ghost"
					size="sm"
					onclick={() => {
						selecting = undefined;
						reset();
					}}>{m.common_cancel()}</Button
				>
			{:else}<WeekPreferencesMenu
					{preferences}
					days={weekdayOptions}
					onchange={choosePreferences}
				/><Button size="sm" disabled={calendar.isPending || !!calendar.error} onclick={propose}
					><ThemeIcon role="sparkles" class="size-4" />{m.scratchpad_plan_week()}</Button
				>{/if}
		</div>
	</div>
	<div class="grid grid-cols-7 gap-1 sm:gap-2">
		{#each dates as date (date.toString())}
			{@const key = date.toString()}
			{@const saved = planned(key)}
			{@const posts = commitments.filter((c) => c.date === key)}
			{@const suggestion = proposal?.find((p) => p.planned_date === key)}
			{@const first = saved[0]}
			{@const label =
				saved.length > 1
					? m.scratchpad_day_more({ count: saved.length })
					: first
						? title(first)
						: suggestion
							? proposalTitle(suggestion)
							: ''}
			<button
				type="button"
				data-scratch-day={key}
				class={[
					'flex min-h-20 min-w-0 flex-col items-center rounded-lg border p-1 text-start transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:min-h-24 sm:items-start sm:p-2',
					label ? 'bg-accent text-accent-foreground' : 'border-transparent bg-muted/60',
					suggestion && 'border-dashed border-primary',
					(day === key || hover === key) && 'ring-2 ring-ring'
				]}
				disabled={busy}
				aria-label={[
					m.scratchpad_date({
						date: dateLabel(key, { weekday: 'long', month: 'long', day: 'numeric' })
					}),
					label,
					...posts.map((p) => p.label)
				].join(' ')}
				onclick={() => choose(key)}
				ondragover={(e) => {
					if (e.dataTransfer?.types.includes('application/x-openpost-note')) {
						e.preventDefault();
						hover = key;
					}
				}}
				ondragleave={() => (hover = '')}
				ondrop={(e) => drop(e, key)}
			>
				<span class="flex flex-col items-center gap-0.5 text-xs sm:flex-row sm:gap-1"
					><span class="text-muted-foreground">{dateLabel(key, { weekday: 'short' })}</span><b
						class:text-primary={key === now}>{date.day}</b
					></span
				>
				{#if label}<span
						class="mt-2 hidden w-full text-xs font-medium wrap-anywhere sm:line-clamp-2"
						dir="auto">{label}</span
					><span class="mt-2 size-1.5 rounded-full bg-primary sm:hidden"></span>
				{:else if !posts.length}<span class="mt-1 text-muted-foreground" aria-hidden="true">+</span
					>{/if}
				{#if posts.length}
					<span class="mt-1 flex max-w-full items-center gap-1 text-xs text-muted-foreground"
						><ThemeIcon role="calendar" class="size-3 shrink-0" /><span
							class="hidden truncate sm:inline">{posts[0].label}</span
						></span
					>
				{/if}
			</button>
		{/each}
	</div>
	{#if calendar.error}<InlineNotice tone="error" message={m.calendar_failed_load()}
			>{#snippet actions()}<Button size="sm" variant="ghost" onclick={() => void calendar.refetch()}
					>{m.common_retry()}</Button
				>{/snippet}</InlineNotice
		>{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if selecting}
		<div class="flex flex-wrap items-center justify-between gap-2 text-sm">
			<p class="min-w-0 flex-1 truncate">{m.scratchpad_adjust({ title: selecting.label })}</p>
			{#if find(selecting.id)?.planned_date}<Button
					variant="ghost"
					size="sm"
					onclick={() => choose('')}>{m.scratchpad_unplan()}</Button
				>{/if}
		</div>
	{:else if proposal}
		<div class="grid gap-2 rounded-lg bg-muted/50 p-3 text-sm">
			{#if proposal.length}<strong>{m.scratchpad_plan_preview()}</strong>
				<p class="text-sm text-muted-foreground">
					{m.create_week_spacing({ goal: preferences.goal })}
				</p>
				{#each proposal as choice (choice.id)}
					{@const label = proposalTitle(choice)}
					{#if label}<div class="flex items-center gap-3">
							<Input
								type="date"
								class="w-36 shrink-0"
								min={now}
								value={choice.planned_date}
								aria-label={m.scratchpad_adjust({ title: label })}
								onchange={(e) => {
									const planned_date = e.currentTarget.value;
									if (!planned_date || planned_date < now) {
										e.currentTarget.value = choice.planned_date;
										return;
									}
									proposal = proposal?.map((p) =>
										p.id === choice.id ? { ...p, planned_date } : p
									);
								}}
							/><span class="min-w-0 flex-1 truncate" dir="auto">{label}</span><Button
								variant="ghost"
								size="icon-sm"
								aria-label={m.common_remove()}
								onclick={() => (proposal = proposal?.filter((p) => p.id !== choice.id))}
								><ThemeIcon role="close" class="size-4" /></Button
							>
						</div>{/if}
				{/each}
				<div class="flex flex-wrap items-center justify-between gap-2">
					<p class="text-sm text-muted-foreground">{m.scratchpad_week_hint()}</p>
					<Button size="sm" disabled={busy} onclick={() => proposal && keep(proposal)}
						>{m.scratchpad_keep()}</Button
					>
				</div>
			{:else}<p>
					{booked >= preferences.goal
						? m.create_week_goal_met()
						: planCandidates(notes, drafts).length
							? m.create_week_no_days()
							: m.scratchpad_empty_week()}
				</p>{/if}
		</div>
	{:else if day}
		<div class="grid min-w-0 gap-2 rounded-lg bg-muted/50 p-3">
			{#each commitments.filter((c) => c.date === day) as post (post.id)}
				<a
					class="flex items-center gap-2 text-sm hover:underline"
					href={resolveAppPath('/publications/' + encodeURIComponent(post.id))}
				>
					<span class="text-xs text-muted-foreground"
						>{post.status === 'published'
							? m.calendar_status_published()
							: m.calendar_status_scheduled()}</span
					>
					<span class="truncate">{post.label}</span>
				</a>
			{/each}
			{#each planned(day) as n (n.id)}<div class="flex min-w-0 items-center justify-between gap-2">
					<button class="truncate text-sm underline focus-visible:ring-2" onclick={() => jump(n.id)}
						>{title(n)}</button
					><Button
						variant="ghost"
						size="sm"
						onclick={() => (selecting = { id: n.id, label: title(n) })}>{m.common_plan()}</Button
					>
				</div>{/each}
			<form
				class="flex gap-2"
				onsubmit={(e) => {
					e.preventDefault();
					if (text.trim())
						void perform(async () => {
							await saveNote({
								workspace_id: workspaceId,
								...splitCapture(text),
								planned_date: day
							});
						});
				}}
			>
				<Input
					bind:value={text}
					maxlength={50000}
					disabled={busy}
					aria-label={m.scratchpad_new({ date: dateLabel(day) })}
					placeholder={m.scratchpad_new({ date: dateLabel(day) })}
				/>
				<Button type="submit" disabled={!text.trim() || busy}>{m.common_add()}</Button>
			</form>
		</div>
	{/if}
</section>
