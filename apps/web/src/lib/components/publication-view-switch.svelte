<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { publicationView, type PublicationView } from '#lib/stores/publication-view.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	let { view }: { view: PublicationView } = $props();
	$effect(() => publicationView.remember(view));
	function viewHref(target: PublicationView) {
		const href =
			target === 'calendar'
				? '/calendar'
				: target === 'grid'
					? publicationView.gridHref
					: publicationView.listHref;
		const workspace = page.url.searchParams.get('workspace_id');
		return resolveAppPath(
			workspace
				? `${href}${href.includes('?') ? '&' : '?'}workspace_id=${encodeURIComponent(workspace)}`
				: href
		);
	}
</script>

<nav
	aria-label={m.publication_view_label()}
	class="segments inline-flex w-full items-center gap-1 rounded-lg bg-muted p-1 sm:w-auto"
	{@attach segments}
>
	<Button
		href={viewHref('list')}
		variant="ghost"
		size="sm"
		class={`min-h-11 flex-1 gap-1.5 px-2 sm:min-h-9 sm:gap-2 sm:px-4 ${view === 'list' ? 'text-foreground hover:bg-transparent' : ''}`}
		aria-current={view === 'list' ? 'page' : undefined}
		><ThemeIcon role="publications" class="size-4" />{m.common_list()}</Button
	>
	<Button
		href={viewHref('grid')}
		variant="ghost"
		size="sm"
		class={`min-h-11 flex-1 gap-1.5 px-2 sm:min-h-9 sm:gap-2 sm:px-4 ${view === 'grid' ? 'text-foreground hover:bg-transparent' : ''}`}
		aria-current={view === 'grid' ? 'page' : undefined}
		><ThemeIcon role="layout" class="size-4" />{m.publication_view_grid()}</Button
	>

	<Button
		href={viewHref('calendar')}
		variant="ghost"
		size="sm"
		class={`min-h-11 flex-1 gap-1.5 px-2 sm:min-h-9 sm:gap-2 sm:px-4 ${view === 'calendar' ? 'text-foreground hover:bg-transparent' : ''}`}
		aria-current={view === 'calendar' ? 'page' : undefined}
		><ThemeIcon role="calendar" class="size-4" />{m.common_calendar()}</Button
	>
</nav>
