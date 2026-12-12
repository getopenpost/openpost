<script lang="ts">
	import Logo from '#lib/components/Logo.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import type { ThemePreviewCopy } from './theme-preview-copy.js';

	/** The app's left sidebar, drawn without its stores so it can render inside a preview. */
	interface Props {
		copy: ThemePreviewCopy;
		active: ThemeIconRole;
	}

	let { copy, active }: Props = $props();
	const itemClass =
		'flex h-8 items-center gap-2 rounded-[calc(var(--radius-sm)+2px)] px-2 text-sm [&_svg]:size-4 [&_svg]:shrink-0';
</script>

{#snippet item(entry: ThemePreviewCopy['sidebarNavigation'][number])}
	<div
		data-theme-type="label"
		data-theme-navigation-item
		data-active={entry.role === active}
		class={[
			itemClass,
			entry.role === active
				? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
				: 'text-sidebar-foreground'
		]}
	>
		<ThemeIcon role={entry.role} />
		<span class="truncate">{entry.label}</span>
	</div>
{/snippet}

<aside
	data-slot="sidebar"
	class="preview-sidebar flex shrink-0 flex-col gap-2 border-e border-sidebar-border bg-sidebar bg-[image:var(--theme-asset-sidebar-decoration)] bg-bottom bg-no-repeat p-2 text-sidebar-foreground"
	style="width: min(var(--theme-sidebar-width, 16rem), 34%);"
>
	<div class="flex items-center gap-1">
		<Logo width={22} height={22} decorative class="ms-1 shrink-0" />
		<div class="flex min-h-9 min-w-0 flex-1 items-center gap-1 px-1.5">
			<span class="min-w-0 flex-1 truncate text-sm font-semibold">{copy.workspaceName}</span>
			<ThemeIcon role="chevron-down" class="size-4 shrink-0 text-sidebar-foreground/60" />
		</div>
		<span class="grid size-8 place-items-center text-sidebar-foreground/70">
			<ThemeIcon role="notification" class="size-4" />
		</span>
	</div>
	<Button size="sm" intent="focal" class="w-full gap-2">
		<ThemeIcon role="compose" class="size-4" />
		{copy.newPost}
	</Button>
	<div class={[itemClass, 'text-sidebar-foreground/70']}>
		<ThemeIcon role="search" />
		<span class="min-w-0 flex-1 truncate">{copy.search}</span>
		<kbd dir="ltr" class="ms-auto shrink-0 font-sans text-xs text-sidebar-foreground/55">⌘K</kbd>
	</div>

	<div class="flex min-h-0 flex-1 flex-col overflow-hidden">
		<nav class="mt-2 flex flex-col gap-0.5" aria-label={copy.previewNavigation}>
			{#each copy.sidebarNavigation as entry (entry.role)}
				{@render item(entry)}
			{/each}
		</nav>

		<section class="preview-up-next mt-3 px-2">
			<div class="flex items-center justify-between text-xs text-sidebar-foreground/70">
				<span class="flex items-center gap-1.5">
					{copy.upNext}
					<span
						class="grid size-4 place-items-center rounded-full bg-sidebar-accent text-[0.625rem] text-sidebar-accent-foreground"
						>{copy.upNextItems.length}</span
					>
				</span>
				<span>{copy.viewAll}</span>
			</div>
			<ul class="mt-2 space-y-2">
				{#each copy.upNextItems as entry (entry.title)}
					<li class="border-s-2 border-primary ps-2">
						<p data-theme-type="label" class="truncate text-xs">{entry.title}</p>
						<p data-theme-type="metadata" class="text-sidebar-foreground/60">{entry.time}</p>
					</li>
				{/each}
			</ul>
		</section>
	</div>

	<div class="flex flex-col gap-0.5">
		{#each copy.sidebarFooter as entry (entry.role)}
			{@render item(entry)}
		{/each}
		<div class="flex h-11 items-center gap-2 px-2">
			<span
				class="grid size-7 shrink-0 place-items-center rounded-md bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground"
				>RS</span
			>
			<span class="grid min-w-0 flex-1 leading-tight">
				<span class="truncate text-xs font-medium">{copy.userName}</span>
				<span class="truncate text-[0.6875rem] text-sidebar-foreground/62">{copy.userEmail}</span>
			</span>
			<ThemeIcon role="more-horizontal" class="size-4 shrink-0 text-sidebar-foreground/70" />
		</div>
	</div>
</aside>
