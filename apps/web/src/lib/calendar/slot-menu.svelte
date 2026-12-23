<script lang="ts" module>
	import type { CalendarDate } from '@internationalized/date';

	export interface FreeSlot {
		date: CalendarDate;
		/** Workspace clock time as "HH:MM". */
		time: string;
		anchor: HTMLElement;
	}
</script>

<script lang="ts">
	import { activityPublicationsQueryOptions } from '@openpost/query-catalog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { IsMobile } from '@openpost/ui/hooks/is-mobile.svelte.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createQuery } from '@tanstack/svelte-query';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import PostPicture from '#lib/components/post-picture.svelte';
	import { workspaceScheduleToISO } from '#lib/components/compose/schedule-timezone.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { formatWallClockTime } from '#lib/relative-time.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { formatDay } from './calendar-format.ts';
	import { openDraft, scheduleDraftAt } from './schedule-draft.ts';
	import { slotDrafts, type SlotDraft } from './slot-drafts.ts';

	/** What can go into a free time: a new post, or a draft that is waiting for a date. */
	let {
		workspaceId,
		timeZone,
		enabled,
		oncreate,
		onpick
	}: {
		workspaceId: string;
		timeZone: string;
		enabled: boolean;
		oncreate: (slot: FreeSlot) => void;
		/** Takes the chosen draft instead of scheduling it, while a week is being planned. */
		onpick?: (id: string, at: string) => void;
	} = $props();

	const phone = new IsMobile();
	let open = $state(false);
	let slot = $state.raw<FreeSlot>();
	let busy = false;

	const query = createQuery(() => ({
		...activityPublicationsQueryOptions(queryAPI, workspaceId, 'draft', { limit: 20 }),
		enabled: enabled && Boolean(workspaceId)
	}));
	const drafts = $derived(slotDrafts(query.data?.items ?? []));
	const label = $derived(
		slot
			? `${formatDay(slot.date, { weekday: 'short', day: 'numeric', month: 'short' })}, ${formatWallClockTime(slot.time)}`
			: ''
	);

	/** With no draft to offer there is nothing to choose, so it goes straight to a new post. */
	export function show(next: FreeSlot) {
		if (query.data && drafts.length === 0) return oncreate(next);
		slot = next;
		open = true;
	}

	async function choose({ publication, missing }: SlotDraft) {
		if (!slot || busy) return;
		const at = workspaceScheduleToISO(slot.date, slot.time, timeZone);
		if (onpick && at) return onpick(publication.id, at);
		if (missing || !at) return openDraft(publication.id);
		busy = true;
		await scheduleDraftAt(publication, at, label);
		busy = false;
	}

	function returnFocus(event: Event) {
		event.preventDefault();
		if (slot?.anchor.isConnected) slot.anchor.focus();
	}
</script>

{#snippet choices()}
	<DropdownMenu.Label class="pb-1 text-sm font-medium text-foreground">{label}</DropdownMenu.Label>
	<DropdownMenu.Item class="min-h-9 text-sm" onSelect={() => slot && oncreate(slot)}>
		<span class="grid size-8 shrink-0 place-items-center"
			><ThemeIcon role="add" class="size-4" /></span
		>{m.common_new_post()}
	</DropdownMenu.Item>
	{#if query.isPending}
		<DropdownMenu.Separator />
		<div class="grid gap-2 p-2" aria-hidden="true">
			<Skeleton class="h-8" /><Skeleton class="h-8 w-4/5" />
		</div>
	{:else if drafts.length}
		<DropdownMenu.Separator />
		<DropdownMenu.Group>
			<DropdownMenu.GroupHeading>{m.common_drafts()}</DropdownMenu.GroupHeading>
			{#each drafts as draft (draft.publication.id)}
				<DropdownMenu.Item
					class="min-h-11 flex-nowrap text-sm"
					textValue={draft.words}
					onSelect={() => void choose(draft)}
				>
					<span class="grid size-8 shrink-0 place-items-center text-muted-foreground">
						<PostPicture publication={draft.publication} class="size-8">
							<ThemeIcon role="file" class="size-4" />
						</PostPicture>
					</span>
					<span class="min-w-0 flex-1">
						<span class="block truncate text-ui-start leading-5" dir="auto">{draft.words}</span>
						{#if draft.missing}
							<span class="block truncate text-xs text-muted-foreground">{draft.missing}</span>
						{/if}
					</span>
					{#if !draft.missing}
						<span class="shrink-0 text-muted-foreground">
							<span class="flex items-center gap-1" aria-hidden="true">
								{#each draft.platforms.slice(0, 4) as platform (platform)}
									<PlatformIcon {platform} class="size-3.5" />
								{/each}
							</span>
							<span class="sr-only">{draft.platforms.map(getPlatformName).join(', ')}</span>
						</span>
					{/if}
				</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Group>
	{/if}
{/snippet}

<DropdownMenu.Root bind:open>
	{#if phone.current}
		<DropdownMenu.SheetContent aria-label={label} onCloseAutoFocus={returnFocus}>
			{@render choices()}
		</DropdownMenu.SheetContent>
	{:else}
		<DropdownMenu.Content
			customAnchor={slot?.anchor}
			aria-label={label}
			class="w-80"
			onCloseAutoFocus={returnFocus}
		>
			{@render choices()}
		</DropdownMenu.Content>
	{/if}
</DropdownMenu.Root>
