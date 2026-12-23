<!-- Gives a note a day of its own. A day is a thought, not a schedule. -->
<script lang="ts">
	import type { ScratchpadItem } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { workspaceClock } from '#lib/components/compose/schedule-timezone.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { moveNotes } from './client.ts';
	import { formatDate } from '#lib/relative-time.ts';

	let {
		open = $bindable(false),
		note,
		title,
		timeZone
	}: {
		open?: boolean;
		note: ScratchpadItem | undefined;
		title: string;
		timeZone: string;
	} = $props();

	let date = $state('');
	let error = $state('');
	let busy = $state(false);
	const today = $derived(open ? workspaceClock(timeZone).date.toString() : '');
	$effect.pre(() => {
		if (!open) return;
		date = note?.planned_date ?? '';
		error = '';
	});

	async function save(planned_date: string) {
		if (!note || busy) return;
		busy = true;
		error = '';
		const { id, workspace_id, revision, planned_date: before } = note;
		try {
			const [saved] = await moveNotes(workspace_id, [
				{ id, expected_revision: revision, planned_date }
			]);
			open = false;
			showToast(
				planned_date
					? m.scratchpad_single_plan({ date: formatDate(planned_date, 'UTC') })
					: m.scratchpad_date_removed(),
				'success',
				saved && {
					actionLabel: m.common_undo(),
					onAction: () =>
						void moveNotes(workspace_id, [
							{ id, expected_revision: saved.revision, planned_date: before }
						]).catch((cause) => showToast(toUserMessage(cause, m.scratchpad_failed()), 'error'))
				}
			);
		} catch (cause) {
			error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.scratchpad_add_date()}</Dialog.Title>
			<Dialog.Description class="line-clamp-2 wrap-anywhere" dir="auto">{title}</Dialog.Description>
		</Dialog.Header>
		<form
			class="grid gap-4"
			onsubmit={(event) => {
				event.preventDefault();
				if (date && date >= today) void save(date);
			}}
		>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<Input
				type="date"
				min={today}
				aria-label={m.scratchpad_add_date()}
				bind:value={date}
				disabled={busy}
			/>
			<p class="text-sm text-muted-foreground">{m.scratchpad_week_hint()}</p>
			<Dialog.Footer>
				{#if note?.planned_date}
					<Button
						type="button"
						variant="ghost"
						class="sm:me-auto"
						disabled={busy}
						onclick={() => save('')}>{m.scratchpad_unplan()}</Button
					>
				{/if}
				<Button type="button" variant="outline" disabled={busy} onclick={() => (open = false)}
					>{m.common_cancel()}</Button
				>
				<Button type="submit" disabled={busy || !date || date < today}>{m.common_plan()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
