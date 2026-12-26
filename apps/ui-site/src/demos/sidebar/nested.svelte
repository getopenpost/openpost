<script lang="ts">
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import Plus from '@lucide/svelte/icons/plus';
	import StudioIcon from '@lucide/svelte/icons/shapes';

	const tools = ['Image Editor', 'Video Editor', 'Recorder'];
	let current = $state('Video Editor');
</script>

<Sidebar.Provider class="h-auto w-56 overflow-hidden rounded-lg border border-sidebar-border">
	<Sidebar.Root collapsible="none">
		<Sidebar.Content>
			<Sidebar.Group>
				<Sidebar.GroupLabel>Create</Sidebar.GroupLabel>
				<Sidebar.GroupAction aria-label="New project"><Plus /></Sidebar.GroupAction>
				<Sidebar.Menu>
					<Sidebar.MenuItem>
						<Sidebar.MenuButton><StudioIcon />Studio</Sidebar.MenuButton>
						<Sidebar.MenuSub>
							{#each tools as tool (tool)}
								<Sidebar.MenuSubItem>
									<Sidebar.MenuSubButton
										href="/components/sidebar"
										isActive={current === tool}
										onclick={() => (current = tool)}>{tool}</Sidebar.MenuSubButton
									>
								</Sidebar.MenuSubItem>
							{/each}
						</Sidebar.MenuSub>
					</Sidebar.MenuItem>
				</Sidebar.Menu>
			</Sidebar.Group>
		</Sidebar.Content>
	</Sidebar.Root>
</Sidebar.Provider>
