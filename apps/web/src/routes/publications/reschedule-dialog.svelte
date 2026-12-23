<script lang="ts">
	import { untrack } from 'svelte';
	import type { CalendarDate } from '@internationalized/date';
	import ComposerScheduleDialog from '#lib/components/composer-schedule-dialog.svelte';
	import {
		workspaceClock,
		workspaceScheduleFromISO,
		workspaceScheduleToISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import type { PostItem } from './post-item.ts';
	import { movePostToDrafts, reschedulePost } from './post-moves.ts';
	import { momentLabel } from './post-time.ts';

	/** Mount one per post; it opens with the post's current time. */
	let { post, timeZone, onclose }: { post: PostItem; timeZone: string; onclose: () => void } =
		$props();

	const current = untrack(() =>
		workspaceScheduleFromISO(post.publication.scheduled_at ?? '', timeZone)
	);
	let open = $state(true);
	let date = $state.raw(current?.date);
	let time = $state<string | null>(current?.time ?? null);

	/** Every step of the workspace's posting hours that is still ahead on a date. */
	function pickerTimes(day: CalendarDate): string[] {
		const { slot_start_hour, slot_end_hour, slot_interval_minutes: step } = workspaceCtx.settings;
		if (!Number.isInteger(step) || step < 1) return [];
		const clock = workspaceClock(timeZone);
		const today = day.compare(clock.date) === 0;
		const times: string[] = [];
		for (let minutes = slot_start_hour * 60; minutes <= slot_end_hour * 60; minutes += step) {
			if (minutes >= 24 * 60 || (today && minutes <= clock.minutes)) continue;
			const value = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
			if (workspaceScheduleToISO(day, value, timeZone)) times.push(value);
		}
		return times;
	}

	async function save(): Promise<string> {
		const at = date && time ? workspaceScheduleToISO(date, time, timeZone) : undefined;
		if (!at || Date.parse(at) === Date.parse(post.publication.scheduled_at ?? '')) return '';
		let problem = '';
		await reschedulePost(
			post.publication,
			at,
			timeZone,
			m.calendar_rescheduled({
				title: post.words.slice(0, 48) || m.common_untitled_post(),
				date: momentLabel(at, timeZone, Date.now())
			}),
			(message) => {
				problem = message;
			}
		);
		return problem;
	}
</script>

<ComposerScheduleDialog
	bind:open={
		() => open,
		(next) => {
			open = next;
			if (!next) onclose();
		}
	}
	bind:selectedDate={date}
	bind:selectedTime={time}
	workspaceId={post.publication.workspace_id}
	publicationId={post.id}
	{pickerTimes}
	timezone={timeZone}
	weekStartsOn={workspaceCtx.weekStartsOn}
	defaultRandomDelayMinutes={post.publication.random_delay_minutes}
	submitLabel={m.compose_reschedule()}
	onSchedule={save}
	onClear={() => void movePostToDrafts(post.publication, timeZone)}
/>
