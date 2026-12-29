<script lang="ts">
	import { page } from '$app/state';
	import * as InputGroup from '@openpost/ui/components/input-group';
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import Search from '@lucide/svelte/icons/search';
	import { groups } from '#lib/demos/registry.ts';
	import { examples } from './examples.ts';

	const sidebar = Sidebar.useSidebar();
	let query = $state('');

	const sections = $derived(
		[
			{
				name: 'Pages',
				links: examples.map(({ slug, name }) => ({ href: `/examples/${slug}`, name }))
			},
			...groups.map(({ name, entries }) => ({
				name,
				links: entries.map((entry) => ({ href: `/components/${entry.slug}`, name: entry.name }))
			}))
		]
			.map((section) => ({
				...section,
				links: section.links.filter(({ name }) =>
					name.toLowerCase().includes(query.trim().toLowerCase())
				)
			}))
			.filter(({ links }) => links.length > 0)
	);

	// Enter opens the first match, so finding a component never needs the pointer.
	function openFirst(event: SubmitEvent) {
		event.preventDefault();
		if (query.trim()) document.querySelector<HTMLElement>('#site-links a')?.click();
	}
</script>

<Sidebar.Header class="gap-3 p-3">
	<form onsubmit={openFirst}>
		<InputGroup.Root>
			<InputGroup.Addon><Search /></InputGroup.Addon>
			<InputGroup.Input
				type="search"
				placeholder="Find"
				aria-label="Find a component or page"
				bind:value={query}
			/>
		</InputGroup.Root>
	</form>
</Sidebar.Header>
<Sidebar.Content id="site-links" role="navigation" aria-label="Components and pages">
	{#each sections as section (section.name)}
		<Sidebar.Group>
			<Sidebar.GroupLabel>{section.name}</Sidebar.GroupLabel>
			<Sidebar.GroupContent>
				<Sidebar.Menu>
					{#each section.links as link (link.href)}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton isActive={page.url.pathname === link.href} class="text-sm">
								{#snippet child({ props })}
									<a
										{...props}
										href={link.href}
										aria-current={page.url.pathname === link.href ? 'page' : undefined}
										onclick={() => sidebar.setOpenMobile(false)}
									>
										{link.name}
									</a>
								{/snippet}
							</Sidebar.MenuButton>
						</Sidebar.MenuItem>
					{/each}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
	{:else}
		<p role="status" class="px-4 text-sm wrap-anywhere text-muted-foreground">
			No matches for “<bdi>{query.trim()}</bdi>”.
		</p>
	{/each}
</Sidebar.Content>
