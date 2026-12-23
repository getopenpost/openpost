<script lang="ts">
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { segments } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Snippet } from 'svelte';

	export type CalendarMode = 'month' | 'week';

	let {
		title,
		timeZone,
		mode,
		atToday,
		canManage,
		refreshing,
		stacked,
		fixed = false,
		onmode,
		onpage,
		ontoday,
		onrefresh,
		children
	}: {
		title: string;
		timeZone: string;
		mode: CalendarMode;
		atToday: boolean;
		canManage: boolean;
		refreshing: boolean;
		/** On phones the period and the menu take a row of their own. */
		stacked: boolean;
		/** The view cannot change now, as while a phone lists the days of a plan. */
		fixed?: boolean;
		onmode: (mode: CalendarMode) => void;
		onpage: (delta: number) => void;
		ontoday: () => void;
		onrefresh: () => void;
		/** Filters and planning, between the view and the menu. */
		children: Snippet;
	} = $props();

	const zoneCity = $derived((timeZone.split('/').pop() ?? timeZone).replaceAll('_', ' '));
	const modes = $derived([
		{ value: 'month', label: m.calendar_month_view() },
		{ value: 'week', label: m.calendar_week_view() }
	] as const);
</script>

{#snippet menu()}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button {...props} variant="ghost" size="icon-sm" aria-label={m.common_more_actions()}>
					<ThemeIcon role="more-horizontal" class="size-4" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end" class="w-52">
			<DropdownMenu.Item disabled={refreshing} onSelect={onrefresh}>
				<ThemeIcon role="refresh" class="size-4" />{m.common_refresh()}
			</DropdownMenu.Item>
			{#if canManage}
				<DropdownMenu.Item>
					{#snippet child({ props })}
						<a {...props} href={resolveAppPath('/settings?tab=schedule#posting-schedule')}>
							<ThemeIcon role="time" class="size-4" />{m.settings_posting_schedule()}
						</a>
					{/snippet}
				</DropdownMenu.Item>
				<DropdownMenu.Item>
					{#snippet child({ props })}
						<a {...props} href={resolveAppPath('/settings?tab=general')}>
							<ThemeIcon role="language" class="size-4" />{m.common_timezone()} · {zoneCity}
						</a>
					{/snippet}
				</DropdownMenu.Item>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}

<div
	class={[
		'flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-2',
		stacked ? 'justify-between' : 'justify-end'
	]}
>
	<div class={['flex min-w-0 items-center', stacked && 'basis-full']}>
		{#if !atToday}
			<Button variant="ghost" size="sm" onclick={ontoday}>{m.common_today()}</Button>
		{/if}
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label={mode === 'month' ? m.calendar_previous() : m.calendar_previous_week()}
			onclick={() => onpage(-1)}
		>
			<ThemeIcon role="chevron-left" class="size-4" />
		</Button>
		<p
			class={[
				'truncate text-sm font-semibold',
				stacked ? 'order-first min-w-0 flex-1' : 'min-w-34 px-1.5 text-center'
			]}
			data-testid="calendar-period"
			aria-live="polite"
		>
			{title}
		</p>
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label={mode === 'month' ? m.calendar_next() : m.calendar_next_week()}
			onclick={() => onpage(1)}
		>
			<ThemeIcon role="chevron-right" class="size-4" />
		</Button>
		{#if stacked}{@render menu()}{/if}
	</div>
	{#if !fixed}<div
			class="segments inline-flex gap-0.5 rounded-lg bg-muted p-0.5"
			{@attach segments}
			role="group"
			aria-label={m.common_calendar()}
		>
			{#each modes as { value, label } (value)}
				<Button
					variant="ghost"
					size="sm"
					class={[
						stacked ? 'px-2.5' : 'px-3',
						mode === value ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
					]}
					aria-pressed={mode === value}
					onclick={() => onmode(value)}>{label}</Button
				>
			{/each}
		</div>
	{/if}
	{@render children()}
	{#if !stacked}{@render menu()}{/if}
</div>
