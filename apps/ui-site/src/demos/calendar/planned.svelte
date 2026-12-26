<script lang="ts">
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { Calendar, Day } from '@openpost/ui/components/calendar';

	const planned = new Set(['2026-10-06', '2026-10-09', '2026-10-15', '2026-10-22', '2026-10-27']);
	let chosen = $state<DateValue | undefined>(new CalendarDate(2026, 10, 15));
</script>

<Calendar
	type="single"
	bind:value={chosen}
	minValue={new CalendarDate(2026, 10, 5)}
	weekStartsOn={1}
	fixedWeeks
	class="w-full max-w-sm bg-transparent p-0"
>
	{#snippet day({ day })}
		<Day class="relative w-full">
			{day.day}
			{#if planned.has(day.toString())}
				<span class="absolute bottom-0.5 size-1 rounded-full bg-current" aria-hidden="true"></span>
				<span class="sr-only">, post planned</span>
			{/if}
		</Day>
	{/snippet}
</Calendar>
