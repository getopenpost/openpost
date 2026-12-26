<script lang="ts">
	import * as Popover from '@openpost/ui/components/popover';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import type { createCollection } from './collection.svelte.ts';
	import { isInspiration } from './plan.ts';
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
	import { moveNotes } from './client.ts';
	import { formatDate } from '#lib/relative-time.ts';
	import SectionLoading from '#lib/components/section-loading.svelte';

	let {
		collection,
		workspaceId,
		timeZone,
		selectedDate,
		today
	}: {
		collection: ReturnType<typeof createCollection>;
		workspaceId: string;
		timeZone: string;
		selectedDate: string;
		today: string;
	} = $props();
	let open = $state(false);
	let date = $state('');
	let error = $state('');
	let busy = $state(false);
	let search = $state('');
	let draft = $state<PlannableDraft | null>(null);
	let dialogOpen = $state(false);
	let suggestedDate = $state('');
	// What still needs a date comes first; dated drafts follow in the order they are planned.
	const choices = $derived([
		...collection.planning
			.filter((n) => !n.publication_id && !n.planned_date && !isInspiration(n))
			.map((n) => ({
				id: n.id,
				label: collection.title(n),
				revision: n.revision,
				post: null,
				at: '',
				day: ''
			})),
		...collection.allDrafts
			.map((post) => {
				const idea = collection.planning.find((n) => n.publication_id === post.id)?.planned_date;
				const at = post.scheduled_at ?? idea ?? '';
				return {
					id: post.id,
					label: collection.publicationTitles.get(post.id) ?? m.common_untitled_post(),
					revision: post.revision,
					post,
					at,
					// An idea's date is a day without a time zone.
					day: at && formatDate(at, post.scheduled_at ? timeZone : 'UTC')
				};
			})
			.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
	]);
	function choose(item: (typeof choices)[number]) {
		const { post } = item;
		if (!post) {
			selected = item;
			date = selectedDate >= today ? selectedDate : '';
			return;
		}
		const note = collection.planning.find((n) => n.publication_id === post.id);
		suggestedDate = note?.planned_date || selectedDate;
		draft = {
			id: post.id,
			workspaceId,
			title: item.label,
			revision: post.revision,
			scheduledAt: post.scheduled_at ?? ''
		};
		open = false;
		dialogOpen = true;
	}
	const undatedCount = $derived(choices.filter((c) => !c.at).length);
	let selected = $state<(typeof choices)[number]>();
	function reset() {
		search = '';
		date = '';
		selected = undefined;
		error = '';
	}
	async function save() {
		if (busy || !selected || !date || date < today) return;
		busy = true;
		error = '';
		try {
			const { id, revision } = selected;
			await moveNotes(workspaceId, [{ id, expected_revision: revision, planned_date: date }]);
			open = false;
			showToast(m.scratchpad_single_plan({ date: formatDate(date, 'UTC') }), 'success');
		} catch (cause) {
			error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
</script>

<Popover.Root
	bind:open
	onOpenChange={(next) => {
		if (next) reset();
	}}
>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="ghost" size="sm" disabled={busy}>
				<ThemeIcon role="file" class="size-4" />{m.scratchpad_undated()}
				{#if undatedCount}<span class="text-xs text-muted-foreground tabular-nums"
						>{undatedCount}</span
					>{/if}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="end" class="grid w-80 max-w-[calc(100vw-2rem)] gap-3 p-3">
		<div class="flex items-center justify-between gap-2">
			<strong class="text-sm">{m.scratchpad_undated()}</strong>
			<Button variant="ghost" size="sm" href={resolveAppPath('/ideas')}
				>{m.scratchpad_open_ideas()}</Button
			>
		</div>
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{#if collection.error}
			<InlineNotice tone="error" message={m.scratchpad_error()} />
			<Button variant="outline" onclick={collection.retry}>{m.common_retry()}</Button>
		{:else if selected}
			<p class="line-clamp-3 text-sm wrap-anywhere" dir="auto">{selected.label}</p>
			<Input
				type="date"
				min={today}
				aria-label={m.scratchpad_add_date()}
				bind:value={date}
				disabled={busy}
			/>
			<p class="text-xs text-muted-foreground">{m.scratchpad_week_hint()}</p>
			<div class="flex justify-end gap-2">
				<Button size="sm" variant="ghost" disabled={busy} onclick={reset}
					>{m.common_cancel()}</Button
				>
				<Button size="sm" disabled={busy || !date || date < today} onclick={save}
					>{m.common_plan()}</Button
				>
			</div>
		{:else if collection.pending}<SectionLoading rows={3} height="h-9" />
		{:else if choices.length}
			<p class="text-sm text-muted-foreground">{m.scratchpad_tentative_help()}</p>
			<Input
				type="search"
				aria-label={m.common_search()}
				placeholder={m.common_search()}
				bind:value={search}
			/>
			<div class="grid max-h-64 min-w-0 auto-rows-max gap-1 overflow-y-auto">
				{#each choices.filter((c) => c.label
						.toLocaleLowerCase()
						.includes(search.trim().toLocaleLowerCase())) as item (item.id)}
					<Button
						size="sm"
						variant="ghost"
						class="min-h-8 min-w-0 justify-start [@media(pointer:coarse)]:min-h-11"
						onclick={() => choose(item)}
					>
						<ThemeIcon role={item.post ? 'edit' : 'calendar'} class="size-4 shrink-0" /><span
							dir="auto"
							class="truncate">{item.label}</span
						>
						{#if item.day}<time
								datetime={item.at}
								class="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">{item.day}</time
							>{:else if item.post}<span class="ms-auto shrink-0 text-xs text-muted-foreground"
								>{m.activity_status_draft()}</span
							>{/if}
					</Button>
				{:else}<p class="text-sm text-muted-foreground">{m.scratchpad_no_results()}</p>{/each}
			</div>
		{:else}<p class="text-sm text-muted-foreground">{m.scratchpad_none_undated()}</p>{/if}
	</Popover.Content>
</Popover.Root>

<PlanDraftDialog bind:open={dialogOpen} {draft} {timeZone} {suggestedDate} />
