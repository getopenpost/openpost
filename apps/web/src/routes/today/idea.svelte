<!-- One thing worth writing, from what the workspace already has. Never a list. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import type { Today } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import PostPicture from '#lib/components/post-picture.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { duplicatePublicationAsDraft } from '#lib/publications/post-actions.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { notesQuery } from '#lib/query/scratchpad.ts';
	import { formatWallClockTime } from '#lib/relative-time.ts';
	import { startPost } from '#lib/scratchpad/client.ts';
	import { publicationPreviewText } from '#lib/publication-preview.ts';
	import { headlineLabel } from '../publications/post-time.ts';
	import { ideas, type Idea } from './ideas.ts';
	import { NO_VALUE } from '#lib/format-number.ts';

	let {
		workspaceId,
		today,
		onwrite
	}: {
		workspaceId: string;
		today: Today;
		onwrite: (date: string, time: string) => void;
	} = $props();

	let turn = $state(0);
	let busy = $state(false);
	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});
	let failure = $state('');
	/** One key per idea, so a second press cannot make a second draft. */
	const attempts = new Map<string, string>();

	const all = $derived(ideas(today));
	const idea = $derived(all[turn % Math.max(1, all.length)]);

	function attempt(key: string) {
		const id = attempts.get(key) ?? crypto.randomUUID();
		attempts.set(key, id);
		return id;
	}

	async function draftFrom(chosen: Exclude<Idea, { kind: 'slot' }>, isCurrent: () => boolean) {
		if (chosen.kind === 'repeat') {
			const outcome = await duplicatePublicationAsDraft(chosen.publication, {
				idempotencyKey: attempt(chosen.key),
				isCurrent
			});
			if (outcome.status === 'failed') failure = outcome.message;
			return outcome.status === 'created' ? outcome.draft.id : '';
		}
		const note = (await queryClient.fetchQuery(notesQuery(workspaceId))).find(
			({ id }) => id === chosen.id
		);
		if (!isCurrent()) return '';
		if (!note) {
			void goto(resolveAppPath('/ideas'));
			return '';
		}
		return (await startPost(note, attempt(chosen.key))).id;
	}

	async function write(chosen: Idea) {
		if (chosen.kind === 'slot') return onwrite(chosen.date, chosen.time);
		if (busy) return;
		const session = captureQueryMutationSession();
		const isCurrent = () => !disposed && queryMutationSessionIsCurrent(session);
		busy = true;
		failure = '';
		try {
			const id = await draftFrom(chosen, isCurrent);
			if (id && isCurrent()) await goto(resolveAppPath(`/publications/${encodeURIComponent(id)}`));
		} catch (cause) {
			if (isCurrent()) failure = toUserMessage(cause, m.publication_copy_failed());
		} finally {
			busy = false;
		}
	}

	function reason(chosen: Idea) {
		if (chosen.kind === 'note') return m.today_idea_note();
		if (chosen.kind === 'slot')
			return m.today_idea_slot_body({ time: formatWallClockTime(chosen.time) });
		const { headline_metric: metric, scheduled_at, created_at } = chosen.publication;
		return m.today_idea_repeat({
			result: metric ? headlineLabel(metric) : NO_VALUE,
			month: new Intl.DateTimeFormat(getLocaleTag(), { month: 'long' }).format(
				new Date(scheduled_at || created_at)
			)
		});
	}
</script>

{#if idea}
	<section aria-labelledby="today-idea" data-testid="today-idea">
		<h2 id="today-idea" class="mb-2 text-base font-semibold">{m.today_idea_title()}</h2>
		<div class="flex flex-wrap items-center gap-x-4 gap-y-3" aria-live="polite">
			{#if idea.kind === 'repeat'}
				<PostPicture publication={idea.publication} class="size-14" />
			{/if}
			<div class="min-w-0 flex-1 basis-[min(16rem,100%)]">
				<p class="line-clamp-3 text-ui-start text-sm [overflow-wrap:anywhere]" dir="auto">
					{idea.kind === 'slot'
						? m.today_idea_slot()
						: idea.kind === 'note'
							? idea.text
							: publicationPreviewText(idea.publication)}
				</p>
				<p class="text-xs text-muted-foreground">{reason(idea)}</p>
				{#if failure}
					<p class="text-xs text-destructive" role="alert">{failure}</p>
				{/if}
			</div>
			<div class="flex max-w-full flex-wrap gap-2">
				{#if all.length > 1}
					<Button
						variant="ghost"
						size="sm"
						disabled={busy}
						onclick={() => {
							turn += 1;
							failure = '';
						}}
					>
						{m.today_idea_another()}
					</Button>
				{/if}
				<Button variant="outline" size="sm" disabled={busy} onclick={() => void write(idea)}>
					{idea.kind === 'repeat' ? m.today_idea_repeat_action() : m.today_idea_write()}
				</Button>
			</div>
		</div>
	</section>
{/if}
