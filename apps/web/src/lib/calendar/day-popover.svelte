<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as Popover from '@openpost/ui/components/popover';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatDay } from './calendar-format.ts';
	import type { CalendarDay } from './calendar-days.ts';
	import type { CalendarView } from './calendar-view.ts';
	import DayAgenda from './day-agenda.svelte';

	/** A day, beside the day. */
	let {
		view,
		day,
		anchor,
		side,
		open = $bindable(false)
	}: {
		view: CalendarView;
		day: CalendarDay | undefined;
		anchor: HTMLElement | null;
		side: 'right' | 'bottom';
		open?: boolean;
	} = $props();

	let content = $state<HTMLElement | null>(null);
	const label = $derived(
		day ? formatDay(day.date, { weekday: 'long', month: 'short', day: 'numeric' }) : ''
	);
</script>

<Popover.Root bind:open>
	<Popover.Content
		bind:ref={content}
		customAnchor={anchor}
		{side}
		align="start"
		sideOffset={6}
		data-testid="calendar-day-view"
		aria-label={label}
		tabindex={-1}
		class="flex max-h-[min(30rem,var(--bits-popover-content-available-height))] w-88 flex-col p-0"
		onOpenAutoFocus={(event) => {
			event.preventDefault();
			content?.focus();
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			// Something else may hold focus by now, such as the next day.
			const active = document.activeElement;
			if (!active || active === document.body || content?.contains(active))
				(anchor?.matches('button') ? anchor : anchor?.querySelector('button'))?.focus();
		}}
	>
		{#if day}
			<div class="flex min-h-12 shrink-0 items-center justify-between gap-2 ps-4 pe-2">
				<h2 class="min-w-0 truncate text-sm font-semibold">{label}</h2>
				{#if view.canCreate && !day.past}
					<Button variant="ghost" size="sm" onclick={() => view.create(day)}>
						<ThemeIcon role="add" class="size-4" />{m.common_create_post()}
					</Button>
				{/if}
			</div>
			<div class="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2">
				<DayAgenda {view} {day} />
			</div>
		{/if}
	</Popover.Content>
</Popover.Root>
