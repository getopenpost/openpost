<script lang="ts">
	import { page } from '$app/state';
	import { Input } from '@openpost/ui/components/input';
	import Search from '@lucide/svelte/icons/search';
	import { groups } from '#lib/demos/registry.ts';
	import { examples } from './examples.ts';

	let { onnavigate }: { onnavigate?: () => void } = $props();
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

<nav class="flex min-h-0 flex-1 flex-col" aria-label="Components and pages">
	<form class="relative px-3 pb-3" onsubmit={openFirst}>
		<Search
			class="pointer-events-none absolute start-5.5 top-1/2 size-4 -translate-y-[calc(50%+0.375rem)] text-muted-foreground"
			aria-hidden="true"
		/>
		<Input
			type="search"
			placeholder="Find"
			aria-label="Find a component or page"
			class="ps-8"
			bind:value={query}
		/>
	</form>
	<div
		id="site-links"
		class="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-3 pb-6"
	>
		{#each sections as section (section.name)}
			<section aria-labelledby="nav-{section.name}">
				<h2 id="nav-{section.name}" class="px-2 pb-1 text-xs font-medium text-muted-foreground">
					{section.name}
				</h2>
				<ul>
					{#each section.links as link (link.href)}
						<li>
							<a
								href={link.href}
								aria-current={page.url.pathname === link.href ? 'page' : undefined}
								class="flex min-h-8 items-center rounded-md px-2 text-sm text-foreground/80 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground [@media(pointer:coarse)]:min-h-11"
								onclick={onnavigate}>{link.name}</a
							>
						</li>
					{/each}
				</ul>
			</section>
		{:else}
			<p class="px-2 text-sm text-muted-foreground">Nothing is called “{query.trim()}”.</p>
		{/each}
	</div>
</nav>
