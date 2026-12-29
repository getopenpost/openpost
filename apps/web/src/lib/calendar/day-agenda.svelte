<script lang="ts">
	import EmptyState from '#lib/components/empty-state.svelte';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatWallClockTime } from '#lib/relative-time.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { CalendarDay } from './calendar-days.ts';
	import { platformLabel, postStateLabel, type CalendarItem } from './calendar-item.ts';
	import type { CalendarView } from './calendar-view.ts';
	import DayNote from './day-note.svelte';
	import PostStateMark from './post-state-mark.svelte';

	/** One day in order: what goes out, and the posting times still free between it. */
	let { view, day }: { view: CalendarView; day: CalendarDay } = $props();

	type Row = { key: string; minutes: number; item?: CalendarItem; slot?: string };
	const items = $derived(view.itemsOn(day.key));
	const notes = $derived(view.notesOn(day.key));
	const rows = $derived.by(() => {
		const list: Row[] = items.map((item) => ({ key: item.key, minutes: item.minutes, item }));
		if (view.canCreate) {
			const occupied = new Set(items.map((item) => item.minutes));
			for (const slot of view.slotsOn(day)) {
				const minutes = Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3));
				if (occupied.has(minutes)) continue;
				occupied.add(minutes);
				list.push({ key: slot, minutes, slot });
			}
		}
		return list.sort((a, b) => a.minutes - b.minutes);
	});
</script>

<DayNote {view} {notes} full />
{#if rows.length === 0 && notes.length === 0}
	<EmptyState
		themeIconRole="calendar"
		title={m.calendar_no_posts_on_day()}
		headingLevel={3}
		size="sm"
		variant="muted"
	/>
{/if}
<ul>
	{#each rows as { key, item, slot } (key)}
		<li>
			{#if item}
				<button type="button" class="row" onclick={() => view.open(item)}>
					<time datetime={item.occursAt}>{view.time(item)}</time>
					<span class="min-w-0 flex-1">
						<span class="line-clamp-2 font-medium wrap-anywhere" dir="auto">{item.title}</span>
						<span class="about">
							<span class={['state', item.state]}>
								<PostStateMark state={item.state} class="size-3 shrink-0" />{postStateLabel(
									item.state
								)}
							</span>
							{#if item.review}
								<span class:font-medium={item.review.prominent}>{item.review.label}</span>
							{/if}
							{#if item.platforms.length}
								<span class="flex items-center gap-1">
									{#each item.platforms.slice(0, 5) as platform (platform)}
										<PlatformIcon {platform} class="size-3.5" />
									{/each}
									<span class="sr-only">{item.platforms.map(platformLabel).join(', ')}</span>
								</span>
							{/if}
						</span>
					</span>
					{#if item.imageId}
						<MediaPreviewImage
							mediaId={item.imageId}
							alt=""
							thumbnailSize="sm"
							class="size-10 shrink-0 rounded-md object-cover"
						/>
					{/if}
				</button>
			{:else if slot}
				<button
					type="button"
					class="row free"
					aria-haspopup="menu"
					onclick={(event) => view.fill(day, slot, event.currentTarget)}
				>
					<time>{formatWallClockTime(slot)}</time>
					<span class="flex-1">{m.compose_schedule_free_slot()}</span>
					<ThemeIcon role="add" class="size-4 shrink-0" />
				</button>
			{/if}
		</li>
	{/each}
</ul>

<style>
	.row {
		display: flex;
		width: 100%;
		min-height: 2.25rem;
		align-items: flex-start;
		gap: 0.75rem;
		border-radius: var(--radius-md);
		outline: none;
		padding: 0.5rem;
		font-size: 0.875rem;
		line-height: 1.25rem;
		text-align: start;
	}
	.row:hover {
		background: var(--accent);
		color: var(--accent-foreground);
	}
	.row:focus-visible {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	.row time {
		min-width: 4.25rem;
		flex-shrink: 0;
		color: var(--muted-foreground);
		font-variant-numeric: tabular-nums;
	}
	.free {
		align-items: center;
		padding-block: 0.25rem;
		color: var(--muted-foreground);
	}
	.about {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.125rem 0.625rem;
		margin-top: 0.125rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
	}
	.state {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
	}
	.failed {
		color: var(--destructive);
		font-weight: 500;
	}
	.retrying {
		color: var(--warning-foreground);
	}
	@media (pointer: coarse) {
		.row {
			min-height: 3rem;
		}
	}
</style>
