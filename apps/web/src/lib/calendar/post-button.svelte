<script lang="ts">
	import type { ClassValue } from 'svelte/elements';
	import { itemName, type CalendarItem } from './calendar-item.ts';
	import type { ChipVariant } from './day-layout.ts';
	import type { CalendarView } from './calendar-view.ts';
	import PostChip from './post-chip.svelte';

	/** A post on a grid: opens on click, moves by drag, long press, or Alt and the arrow keys. */
	let {
		view,
		item,
		variant,
		week = false,
		class: className
	}: {
		view: CalendarView;
		item: CalendarItem;
		variant: ChipVariant;
		week?: boolean;
		class?: ClassValue;
	} = $props();

	const moving = $derived(view.drag.item?.key === item.key);
</script>

<button
	type="button"
	data-calendar-key={item.key}
	data-calendar-item={week ? undefined : ''}
	data-calendar-week-item={week ? '' : undefined}
	data-calendar-tentative={item.state === 'draft' ? '' : undefined}
	class={[
		'post',
		item.movable && 'movable',
		moving && 'moving',
		view.drag.landing === item.key && 'landing',
		className
	]}
	aria-label={itemName(item)}
	aria-describedby={`calendar-post-${item.id}`}
	aria-keyshortcuts={item.movable
		? `Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown${item.plan ? ' L Delete' : ''}`
		: undefined}
	aria-haspopup={item.plan ? 'menu' : undefined}
	disabled={Boolean(item.plan) && !item.movable}
	aria-busy={view.saving(item) || undefined}
	onpointerdown={(event) => view.drag.press(event, item)}
	onkeydown={(event) => {
		if (item.plan) view.plan?.keydown(event, item);
		if (!event.defaultPrevented) view.drag.keydown(event, item);
	}}
	onblur={() => view.drag.blur(item)}
	ondragstart={(event) => event.preventDefault()}
	onclick={(event) =>
		item.plan ? view.plan?.openGhost(item, event.currentTarget) : view.open(item)}
>
	<PostChip {item} {variant} time={view.time(item)} workspaceColor={view.workspaceColor(item)} />
	<span class="sr-only" id={`calendar-post-${item.id}`}>{view.describe(item)}</span>
</button>

<style>
	.post {
		position: relative;
		display: block;
		width: 100%;
		min-width: 0;
		border-radius: var(--radius-md);
		outline: none;
		-webkit-touch-callout: none;
		user-select: none;
	}
	.post:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.movable {
		cursor: grab;
	}
	/* Where it came from stays marked until it is somewhere else. */
	.moving {
		opacity: 0.35;
		cursor: grabbing;
	}
	.landing {
		opacity: 0;
	}
</style>
