<script lang="ts">
	import * as Command from '@openpost/ui/components/command';
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import Inbox from '@lucide/svelte/icons/inbox';
	import SquarePen from '@lucide/svelte/icons/square-pen';
</script>

<Command.Root disableInitialScroll class="h-auto w-full max-w-sm border border-border">
	<Command.Input placeholder="Search or jump to" aria-label="Search or jump to" />
	<Command.List>
		<Command.Empty>No matches</Command.Empty>
		<Command.Group heading="Go to">
			<Command.Item><SquarePen />New post</Command.Item>
			<Command.Item><CalendarDays />Calendar</Command.Item>
			<Command.Item><Inbox />Inbox</Command.Item>
		</Command.Group>
	</Command.List>
</Command.Root>
