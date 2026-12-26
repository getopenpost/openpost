<script lang="ts">
	import * as NavigationMenu from '@openpost/ui/components/navigation-menu';

	const tools = [
		{ name: 'Image Editor', detail: 'Cards, covers and carousels' },
		{ name: 'Video Editor', detail: 'Cut, caption and resize' },
		{ name: 'Recorder', detail: 'Screen, camera and voice' }
	];
</script>

<!-- The menu opens in place, so the page has to leave room under it. -->
<div class="flex h-52 items-start">
	<NavigationMenu.Root viewport={false}>
		<NavigationMenu.List>
			<NavigationMenu.Item>
				<NavigationMenu.Trigger>Studio</NavigationMenu.Trigger>
				<NavigationMenu.Content class="min-w-60">
					{#each tools as { name, detail } (name)}
						<NavigationMenu.Link
							href="/components/navigation-menu"
							class="flex-col items-start gap-0"
						>
							<span class="font-medium">{name}</span>
							<span class="text-muted-foreground">{detail}</span>
						</NavigationMenu.Link>
					{/each}
				</NavigationMenu.Content>
			</NavigationMenu.Item>
			<NavigationMenu.Item>
				<NavigationMenu.Link href="/components/navigation-menu">Pricing</NavigationMenu.Link>
			</NavigationMenu.Item>
			<NavigationMenu.Item>
				<NavigationMenu.Link href="/components/navigation-menu">Guides</NavigationMenu.Link>
			</NavigationMenu.Item>
		</NavigationMenu.List>
	</NavigationMenu.Root>
</div>
