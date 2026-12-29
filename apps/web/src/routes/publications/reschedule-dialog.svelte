<script lang="ts">
	import { shortDraftTitle } from '#lib/calendar/draft-plan.ts';
	import { untrack } from 'svelte';
	import ComposerScheduleDialog from '#lib/components/composer-schedule-dialog.svelte';
	import { pickerTimes } from '#lib/components/compose/schedule-slots.ts';
	import {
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

	async function save(): Promise<string> {
		const at = date && time ? workspaceScheduleToISO(date, time, timeZone) : undefined;
		if (!at || Date.parse(at) === Date.parse(post.publication.scheduled_at ?? '')) return '';
		let problem = '';
		await reschedulePost(
			post.publication,
			at,
			timeZone,
			m.calendar_rescheduled({
				title: shortDraftTitle(post.words, 48) || m.common_untitled_post(),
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
	pickerTimes={(day) => pickerTimes(day, workspaceCtx.settings, timeZone)}
	timezone={timeZone}
	weekStartsOn={workspaceCtx.weekStartsOn}
	defaultRandomDelayMinutes={post.publication.random_delay_minutes}
	scheduled
	submitLabel={m.compose_reschedule()}
	onSchedule={save}
	onClear={() => void movePostToDrafts(post.publication, timeZone)}
/>
