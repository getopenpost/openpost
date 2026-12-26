<script lang="ts">
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { Calendar } from '@openpost/ui/components/calendar';

	let days = $state<DateValue[] | undefined>([
		new CalendarDate(2026, 10, 13),
		new CalendarDate(2026, 10, 15),
		new CalendarDate(2026, 10, 20)
	]);
</script>

<Calendar type="multiple" bind:value={days} weekStartsOn={1} captionLayout="dropdown" />
