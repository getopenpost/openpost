<script lang="ts">
	import type { CalendarDate } from '@internationalized/date';
	import { pickerTimes } from '#lib/components/compose/schedule-slots.ts';
	import {
		parseScheduleDateParam,
		workspaceClock,
		workspaceScheduleFromISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import ComposerScheduleDialog from '#lib/components/composer-schedule-dialog.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { defaultDraftTime, draftScheduleAt, type PlannableDraft } from './draft-plan.ts';
	import { planDraft } from './plan-draft.ts';

	/** The schedule dialog for a draft that only needs a date. It is never queued from here. */
	let {
		open = $bindable(false),
		draft,
		suggestedDate,
		timeZone
	}: {
		open?: boolean;
		draft: PlannableDraft | null;
		suggestedDate?: string;
		timeZone: string;
	} = $props();

	let date = $state.raw<CalendarDate>();
	let time = $state<string | null>(null);

	// Before the dialog mounts, so it starts from the draft's own date.
	$effect.pre(() => {
		if (!open || !draft) return;
		const clock = workspaceClock(timeZone);
		const today = clock.date.toString();
		const current = draft.scheduledAt
			? workspaceScheduleFromISO(draft.scheduledAt, timeZone)
			: undefined;
		const suggested =
			suggestedDate && suggestedDate >= today ? parseScheduleDateParam(suggestedDate) : undefined;
		date = current?.date ?? suggested;
		time =
			current?.time ??
			(suggested ? defaultDraftTime(suggested.toString(), today, clock.minutes) || null : null);
	});

	async function save(): Promise<string> {
		if (!draft || !date || !time) return '';
		const resolved = draftScheduleAt(date, time, timeZone);
		if ('error' in resolved)
			return resolved.error === 'nonexistent'
				? m.compose_invalid_timezone_time()
				: m.calendar_past_date();
		try {
			if (!(await planDraft(draft, resolved.scheduledAt, timeZone))) return '';
		} catch (cause) {
			return toUserMessage(cause, m.calendar_plan_draft_failed());
		}
		showToast(
			m.calendar_draft_planned({
				title: draft.title,
				date: new Date(resolved.scheduledAt).toLocaleString(getLocaleTag(), {
					timeZone,
					dateStyle: 'medium',
					timeStyle: 'short'
				})
			}),
			'success'
		);
		return '';
	}

	async function clear() {
		if (!draft) return;
		try {
			await planDraft(draft, '', timeZone);
		} catch (cause) {
			showToast(toUserMessage(cause, m.calendar_plan_draft_failed()), 'error');
		}
	}
</script>

{#if open && draft}
	{#key draft.id}
		<ComposerScheduleDialog
			bind:open
			bind:selectedDate={date}
			bind:selectedTime={time}
			workspaceId={draft.workspaceId}
			publicationId={draft.id}
			pickerTimes={(day) => pickerTimes(day, workspaceCtx.settings, timeZone)}
			timezone={timeZone}
			weekStartsOn={workspaceCtx.weekStartsOn}
			mode="plan"
			note={m.calendar_plan_draft_hint()}
			onSchedule={save}
			onPlan={save}
			onClear={draft.scheduledAt ? clear : undefined}
		/>
	{/key}
{/if}
