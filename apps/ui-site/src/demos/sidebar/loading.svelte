<script lang="ts">
	import * as Sidebar from '@openpost/ui/components/sidebar';
</script>

<Sidebar.Provider class="h-auto w-56 overflow-hidden rounded-lg border border-sidebar-border">
	<Sidebar.Root collapsible="none">
		<Sidebar.Content>
			<Sidebar.Group>
				<Sidebar.GroupLabel>Drafts</Sidebar.GroupLabel>
				<Sidebar.Menu>
					{#each { length: 4 } as _, index (index)}
						<Sidebar.MenuItem><Sidebar.MenuSkeleton showIcon /></Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.Group>
		</Sidebar.Content>
	</Sidebar.Root>
</Sidebar.Provider>
