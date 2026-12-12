<script lang="ts">
	import * as Popover from '@openpost/ui/components/popover';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { WeekPreferences } from './plan.ts';

	let {
		preferences,
		days,
		onchange
	}: {
		preferences: WeekPreferences;
		/** The displayed week's days, in the workspace's order. */
		days: { value: number; label: string; name: string }[];
		onchange: (next: WeekPreferences) => void;
	} = $props();

	function toggle(value: number) {
		const on = preferences.days.includes(value);
		// Planning needs at least one day.
		if (on && preferences.days.length === 1) return;
		onchange({
			...preferences,
			days: on ? preferences.days.filter((d) => d !== value) : [...preferences.days, value].sort()
		});
	}
</script>

<Popover.Root>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				size="icon-sm"
				variant="ghost"
				aria-label={m.create_week_preferences()}
				title={m.create_week_preferences()}><ThemeIcon role="settings" class="size-4" /></Button
			>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="end"
		collisionPadding={8}
		class="grid w-[min(18rem,calc(100vw-1rem))] gap-3 text-sm"
		aria-label={m.create_week_preferences()}
	>
		<div class="grid gap-1.5" role="group" aria-label={m.create_week_days()}>
			<span class="text-xs text-muted-foreground">{m.create_week_days()}</span>
			<div class="grid grid-cols-7 gap-1">
				{#each days as day (day.value)}
					{@const on = preferences.days.includes(day.value)}
					<Button
						size="sm"
						variant={on ? 'secondary' : 'ghost'}
						class="px-0 text-xs"
						aria-label={day.name}
						title={day.name}
						aria-pressed={on}
						onclick={() => toggle(day.value)}>{day.label}</Button
					>
				{/each}
			</div>
		</div>
		<label class="flex items-center justify-between gap-3">
			<span class="text-xs text-muted-foreground">{m.create_week_goal()}</span>
			<Input
				type="number"
				class="w-16"
				min={1}
				max={7}
				value={preferences.goal}
				onchange={(e) => {
					const goal = Math.round(Number(e.currentTarget.value));
					if (goal >= 1 && goal <= 7) onchange({ ...preferences, goal });
					else e.currentTarget.value = String(preferences.goal);
				}}
			/>
		</label>
	</Popover.Content>
</Popover.Root>
