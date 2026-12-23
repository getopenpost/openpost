<script lang="ts">
	import { CalendarDate } from '@internationalized/date';
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import { queryClient } from '#lib/query/client.ts';
	import SlotMenu, { type FreeSlot } from './slot-menu.svelte';

	let { oncreate }: { oncreate: (slot: FreeSlot) => void } = $props();
	let menu = $state<SlotMenu>();
</script>

<QueryClientProvider client={queryClient}>
	<button
		onclick={(event) =>
			menu?.show({
				date: new CalendarDate(2099, 7, 21),
				time: '12:00',
				anchor: event.currentTarget
			})}>Free slot</button
	>
	<SlotMenu bind:this={menu} workspaceId="slots" timeZone="America/New_York" enabled {oncreate} />
</QueryClientProvider>
