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
	class="segments inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
	data-segments="publication-view"
	{@attach segments}
>
	<Button
		href={viewHref('list')}
		variant="ghost"
		size="sm"
		class={`min-h-11 min-w-11 gap-1.5 px-2 sm:min-h-8 sm:px-3 [@media(pointer:coarse)]:min-h-11 ${view === 'list' ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'}`}
		aria-current={view === 'list' ? 'page' : undefined}
		><ThemeIcon role="publications" class="size-4" /><span class="max-sm:sr-only"
			>{m.common_list()}</span
		></Button
	>
	<Button
		href={viewHref('grid')}
		variant="ghost"
		size="sm"
		class={`min-h-11 min-w-11 gap-1.5 px-2 sm:min-h-8 sm:px-3 [@media(pointer:coarse)]:min-h-11 ${view === 'grid' ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'}`}
		aria-current={view === 'grid' ? 'page' : undefined}
		><ThemeIcon role="layout" class="size-4" /><span class="max-sm:sr-only"
			>{m.publication_view_grid()}</span
		></Button
	>
	<Button
		href={viewHref('calendar')}
		variant="ghost"
		size="sm"
		class={`min-h-11 min-w-11 gap-1.5 px-2 sm:min-h-8 sm:px-3 [@media(pointer:coarse)]:min-h-11 ${view === 'calendar' ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'}`}
		aria-current={view === 'calendar' ? 'page' : undefined}
		><ThemeIcon role="calendar" class="size-4" /><span class="max-sm:sr-only"
			>{m.common_calendar()}</span
		></Button
	>
</nav>
