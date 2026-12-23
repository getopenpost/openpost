<!-- Everything a ghost can do without dragging it. -->
<script lang="ts">
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { IsMobile } from '@openpost/ui/hooks/is-mobile.svelte.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { CalendarItem } from './calendar-item.ts';
	import type { WeekPlan } from './week-plan.svelte.ts';

	let {
		plan,
		label,
		leaveOut
	}: {
		plan: WeekPlan;
		label: (at: string) => string;
		leaveOut: (item: CalendarItem) => void;
	} = $props();

	const phone = new IsMobile();
	const MOST_TIMES = 9;
	let open = $state(false);
	let id = $state('');
	let anchor = $state.raw<HTMLElement>();
	const item = $derived(plan.ghosts.find((ghost) => ghost.id === id));
	/** The rest of its own day, then the best time of every other day. */
	const times = $derived.by(() => {
		if (!open || !item) return [];
		const all = plan.openTimes(id).filter(({ at }) => Date.parse(at) !== Date.parse(item.occursAt));
		const days = [...new Set(all.map(({ day }) => day))];
		return days
			.flatMap((day) =>
				day === item.dayKey
					? all.filter((time) => time.day === day).map(({ at }) => at)
					: [plan.timeOn(id, day)]
			)
			.filter(Boolean)
			.slice(0, MOST_TIMES);
	});

	export function show(ghost: CalendarItem, from: HTMLElement) {
		id = ghost.id;
		anchor = from;
		open = true;
	}

	function returnFocus(event: Event) {
		event.preventDefault();
		if (anchor?.isConnected) anchor.focus();
	}
</script>

{#snippet choices()}
	{#if item}
		<DropdownMenu.Label class="grid max-w-72 gap-0.5 pb-1.5 text-sm">
			<span class="line-clamp-2 font-medium wrap-anywhere text-foreground" dir="auto"
				>{item.title}</span
			>
			<span class={['font-normal', item.plan?.problem && 'text-warning-foreground']}
				>{item.plan?.problem || item.plan?.reason}</span
			>
		</DropdownMenu.Label>
		<DropdownMenu.Item class="min-h-9">
			{#snippet child({ props })}
				<a {...props} href={resolveAppPath(item.href)}>
					<ThemeIcon role="edit" class="size-4" />{item.plan?.problem
						? m.plan_fix()
						: m.common_open_post()}
				</a>
			{/snippet}
		</DropdownMenu.Item>
		<DropdownMenu.Item class="min-h-9" onSelect={() => plan.toggleKept(item.id)}>
			<ThemeIcon role={item.plan?.kept ? 'lock-open' : 'lock'} class="size-4" />{item.plan?.kept
				? m.plan_unkeep()
				: m.plan_keep()}
			{#if !phone.current}<DropdownMenu.Shortcut>L</DropdownMenu.Shortcut>{/if}
		</DropdownMenu.Item>
		<DropdownMenu.Item class="min-h-9" onSelect={() => leaveOut(item)}>
			<ThemeIcon role="remove" class="size-4" />{m.plan_leave_out()}
		</DropdownMenu.Item>
		{#if times.length}
			<DropdownMenu.Separator />
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading>{m.plan_move_to()}</DropdownMenu.GroupHeading>
				{#each times as at (at)}
					<DropdownMenu.Item class="min-h-9 tabular-nums" onSelect={() => plan.place(item.id, at)}
						><ThemeIcon role="time" class="size-4" />{label(at)}</DropdownMenu.Item
					>
				{/each}
			</DropdownMenu.Group>
		{/if}
	{/if}
{/snippet}

<DropdownMenu.Root bind:open>
	{#if phone.current}
		<DropdownMenu.SheetContent aria-label={item?.title} onCloseAutoFocus={returnFocus}>
			{@render choices()}
		</DropdownMenu.SheetContent>
	{:else}
		<DropdownMenu.Content
			customAnchor={anchor}
			aria-label={item?.title}
			class="w-72"
			onCloseAutoFocus={returnFocus}
		>
			{@render choices()}
		</DropdownMenu.Content>
	{/if}
</DropdownMenu.Root>
