<script lang="ts">
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ScratchpadItem } from '@openpost/query-catalog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { CalendarView } from './calendar-view.ts';

	/** Ideas someone put on this day in Create. They have no time and never publish. */
	let {
		view,
		notes,
		more = 0,
		full = false
	}: {
		view: CalendarView;
		notes: readonly ScratchpadItem[];
		more?: number;
		full?: boolean;
	} = $props();
</script>

{#each notes as note (note.id)}
	{@const label = view.noteTitle(note)}
	<a
		href={resolveAppPath('/ideate#scratch-' + encodeURIComponent(note.id))}
		class={[
			'relative flex min-w-0 items-center gap-1.5 rounded-md text-start text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
			full ? 'min-h-9 px-2 text-sm pointer-coarse:min-h-11' : 'h-5.5 px-1.5 text-xs'
		]}
		aria-label={m.scratchpad_planned_label({ title: label })}
	>
		<ThemeIcon role="idea" class="size-3 shrink-0" />
		<span class="truncate" dir="auto">{label}</span>
		{#if full}<span class="ms-auto shrink-0 text-xs">{m.scratchpad_tentative()}</span>{/if}
		{#if more}<span class="ms-auto shrink-0">+{more}</span>{/if}
	</a>
{/each}
