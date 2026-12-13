<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		workspaceClock,
		workspaceScheduleFromISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import { parseDate } from '@internationalized/date';
	import { defaultDraftTime, draftScheduleAt, type PlannableDraft } from './draft-plan.ts';
	import { planDraft } from './plan-draft.ts';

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

	let date = $state('');
	let time = $state('');
	let busy = $state(false);
	let error = $state('');
	const today = $derived(workspaceClock(timeZone).date.toString());

	$effect(() => {
		if (!open || !draft) return;
		const current = draft.scheduledAt
			? workspaceScheduleFromISO(draft.scheduledAt, timeZone)
			: null;
		const clock = workspaceClock(timeZone);
		const todayKey = clock.date.toString();
		const initialDate =
			current?.date.toString() ??
			(suggestedDate && suggestedDate >= todayKey ? suggestedDate : todayKey);
		date = initialDate;
		time = current?.time || defaultDraftTime(initialDate, clock.date.toString(), clock.minutes);
		error = '';
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!draft || busy || !date || !time) return;
		const resolved = draftScheduleAt(parseDate(date), time, timeZone);
		if ('error' in resolved) {
			error =
				resolved.error === 'nonexistent'
					? m.compose_invalid_timezone_time()
					: m.calendar_past_date();
			return;
		}
		const { scheduledAt } = resolved;
		busy = true;
		error = '';
		try {
			const planned = await planDraft(draft, scheduledAt, timeZone);
			if (!planned) return;
			open = false;
			showToast(
				m.calendar_draft_planned({
					title: draft.title,
					date: new Date(scheduledAt).toLocaleString(getLocaleTag(), {
						timeZone,
						dateStyle: 'medium',
						timeStyle: 'short'
					})
				}),
				'success'
			);
		} catch (cause) {
			error = toUserMessage(cause, m.calendar_plan_draft_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{m.calendar_plan_draft_title()}</Dialog.Title>
			<Dialog.Description>{m.calendar_plan_draft_hint()}</Dialog.Description>
		</Dialog.Header>
		<form class="grid gap-3" onsubmit={save}>
			{#if draft}<p class="line-clamp-2 text-sm wrap-anywhere" dir="auto">{draft.title}</p>{/if}
			<div class="grid grid-cols-2 gap-2">
				<Input
					type="date"
					min={today}
					required
					aria-label={m.workflows_date_only()}
					bind:value={date}
					disabled={busy}
				/>
				<Input
					type="time"
					step="900"
					required
					aria-label={m.batch_time()}
					bind:value={time}
					disabled={busy}
				/>
			</div>
			<p class="text-xs text-muted-foreground">{m.common_timezone()} · {timeZone}</p>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<Dialog.Footer class="gap-2">
				<Button type="button" variant="ghost" disabled={busy} onclick={() => (open = false)}
					>{m.common_cancel()}</Button
				>
				<Button type="submit" disabled={busy || !date || !time || date < today}
					>{m.common_plan()}</Button
				>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
