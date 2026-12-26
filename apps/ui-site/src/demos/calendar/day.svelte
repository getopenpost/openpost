<script lang="ts">
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { Calendar } from '@openpost/ui/components/calendar';

	let day = $state<DateValue | undefined>(new CalendarDate(2026, 10, 15));
</script>

<Calendar type="single" bind:value={day} weekStartsOn={1} class="p-0" />
