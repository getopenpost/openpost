<script lang="ts">
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { scheduledDeleteQuestion } from '#lib/publications/delete-question.ts';
	import { publicationDeleteKind } from '#lib/publications/post-menu.ts';
	import RepeatPostDialog from '#lib/workflows/repeat-post-dialog.svelte';
	import type { PostCommands } from './post-commands.svelte.ts';
	import RescheduleDialog from './reschedule-dialog.svelte';

	let { commands }: { commands: PostCommands } = $props();

	const removing = $derived(
		commands.deleting
			? publicationDeleteKind(commands.deleting, commands.canEdit) === 'remove'
			: false
	);
	const scheduled = $derived(scheduledDeleteQuestion(commands.deleting, commands.timeZone));
</script>

<PlanDraftDialog
	bind:open={commands.planOpen}
	draft={commands.planning}
	timeZone={commands.timeZone}
/>

{#if commands.rescheduling}
	<RescheduleDialog
		post={commands.rescheduling}
		timeZone={commands.timeZone}
		onclose={() => (commands.rescheduling = null)}
	/>
{/if}

{#if commands.repeating && commands.canEdit}
	<RepeatPostDialog post={commands.repeating} onclose={() => (commands.repeating = null)} />
{/if}

<DestructiveConfirmDialog
	bind:open={commands.deleteOpen}
	title={removing
		? m.common_remove_from_openpost()
		: (scheduled?.title ?? m.day_posts_delete_confirm())}
	description={removing
		? m.publication_remove_description()
		: (scheduled?.description ?? m.day_posts_delete_body())}
	confirmLabel={removing ? m.common_remove_from_openpost() : undefined}
	onConfirm={commands.delete}
/>
