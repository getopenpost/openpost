<script lang="ts">
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Lightbulb from '@lucide/svelte/icons/lightbulb';
	import Sun from '@lucide/svelte/icons/sun';

	const pages = [
		{ name: 'Today', Icon: Sun },
		{ name: 'Posts', Icon: CalendarDays },
		{ name: 'Inbox', Icon: Inbox, count: 4 },
		{ name: 'Ideas', Icon: Lightbulb }
	];
	let current = $state('Posts');
</script>

<Sidebar.Provider class="h-auto w-56 overflow-hidden rounded-lg border border-sidebar-border">
	<Sidebar.Root collapsible="none">
		<Sidebar.Content>
			<Sidebar.Group>
				<Sidebar.GroupLabel>Little Tram Studio</Sidebar.GroupLabel>
				<Sidebar.Menu>
					{#each pages as { name, Icon, count } (name)}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton isActive={current === name} onclick={() => (current = name)}>
								<Icon />{name}
							</Sidebar.MenuButton>
							{#if count}<Sidebar.MenuBadge>{count}</Sidebar.MenuBadge>{/if}
						</Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.Group>
		</Sidebar.Content>
	</Sidebar.Root>
</Sidebar.Provider>
