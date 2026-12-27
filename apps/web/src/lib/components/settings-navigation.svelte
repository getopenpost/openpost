<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		getSettingsDestinations,
		settingsDestinationIcons,
		type SettingsAccess,
		type SettingsDestination,
		type SettingsDestinationID,
		type SettingsDestinationGroup
	} from '#lib/settings-navigation.ts';
	import { searchSettings, type SettingsSearchResult } from '#lib/settings-search.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	interface Props {
		active: SettingsDestinationID;
		access: SettingsAccess;
		/** `rail` stays beside the panel, `index` is the whole page, `back` leads to the index. */
		layout: 'rail' | 'index' | 'back';
	}

	let { active, access, layout }: Props = $props();

	let query = $state('');
	let searchRoot = $state<HTMLElement>();

	const allDestinations = $derived(getSettingsDestinations(access));
	const groupLabels: Record<SettingsDestinationGroup, string> = $derived({
		you: m.settings_group_you(),
		workspace: workspaceCtx.currentWorkspace?.name || m.settings_workspace(),
		organization: m.settings_audit_organization(),
		instance: m.settings_instance(),
		openpost: m.common_openpost()
	});
	const visibleGroups = $derived(
		(['openpost', 'you', 'workspace', 'organization', 'instance'] as const)
			.map((id) => ({
				id,
				label: groupLabels[id],
				destinations: allDestinations.filter((destination) => destination.group === id)
			}))
			.filter((group) => group.destinations.length > 0)
	);
	const results = $derived(searchSettings(query, allDestinations, groupLabels));

	// Keep the active destination visible even on short screens and deep links.
	$effect(() => {
		const tab = active;
		if (layout !== 'rail' || query.trim() || !searchRoot) return;
		const link = searchRoot.querySelector<HTMLElement>('[data-settings-tab="' + tab + '"]');
		if (link) link.scrollIntoView({ block: 'nearest' });
	});

	function destinationHref(destination: SettingsDestinationID): string {
		return `/settings?tab=${destination}`;
	}

	function openResult(result: SettingsSearchResult) {
		query = '';
		void goto(resolveAppPath(result.href));
	}

	function focusResult(step: number, from?: EventTarget | null) {
		const links = [...(searchRoot?.querySelectorAll<HTMLElement>('[data-settings-result]') ?? [])];
		const next = links.findIndex((link) => link === from) + step;
		if (next < 0) searchRoot?.querySelector('input')?.focus();
		else links[Math.min(next, links.length - 1)]?.focus();
	}

	function searchKeydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (event.key === 'Enter' && results[0]) openResult(results[0]);
		else if (event.key === 'ArrowDown') focusResult(1);
		else if (event.key === 'Escape' && query) query = '';
		else return;
		event.preventDefault();
		event.stopPropagation();
	}

	function resultKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') focusResult(1, event.currentTarget);
		else if (event.key === 'ArrowUp') focusResult(-1, event.currentTarget);
		else if (event.key === 'Escape') {
			query = '';
			searchRoot?.querySelector('input')?.focus();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}
</script>

{#snippet destinationLink(destination: SettingsDestination)}
	<a
		href={resolveAppPath(destinationHref(destination.id))}
		data-settings-tab={destination.id}
		data-cuelume-toggle="toggle"
		class={[
			'flex items-center gap-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
			layout === 'index'
				? 'min-h-12 gap-3 font-medium focus-visible:ring-inset active:bg-navigation-hover/50'
				: 'min-h-8 rounded-md px-2.5 [@media(pointer:coarse)]:min-h-11',
			layout === 'rail' &&
				(active === destination.id
					? 'font-medium text-navigation-active-foreground'
					: 'text-muted-foreground hover:bg-navigation-hover/50 hover:text-foreground')
		]}
		aria-current={layout === 'rail' && active === destination.id ? 'page' : undefined}
	>
		<ThemeIcon
			role={settingsDestinationIcons[destination.id]}
			class={['size-4 shrink-0', layout === 'index' && 'text-muted-foreground']}
		/>
		<span class="min-w-0 flex-1 truncate">{destination.label}</span>
		{#if layout === 'index'}
			<ThemeIcon role="chevron-right" class="size-4 shrink-0 text-muted-foreground" />
		{/if}
	</a>
{/snippet}

<div
	class={[
		'min-w-0',
		layout === 'rail' && 'max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain px-1 pb-3'
	]}
	data-testid="settings-navigation"
>
	{#if layout === 'back'}
		<a
			href={resolveAppPath('/settings')}
			class="-ms-1 inline-flex min-h-11 items-center gap-1 rounded-md pe-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<ThemeIcon role="chevron-left" class="size-4" />
			{m.common_settings()}
		</a>
	{:else}
		<div bind:this={searchRoot}>
			<div role="search" class={['relative', layout === 'rail' ? 'mb-4' : 'mb-5']}>
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					type="search"
					class="ps-8.5"
					bind:value={query}
					onkeydown={searchKeydown}
					aria-label={m.settings_search()}
					placeholder={m.settings_search()}
					autocomplete="off"
				/>
			</div>

			{#if query.trim()}
				<p class="sr-only" role="status">
					{results.length ? '' : m.settings_search_empty({ query: query.trim() })}
				</p>
				{#if results.length}
					<ul class="space-y-0.5" aria-label={m.settings_search()}>
						{#each results as result (result.key)}
							<li>
								<a
									href={resolveAppPath(result.href)}
									data-settings-result
									onclick={() => (query = '')}
									onkeydown={resultKeydown}
									class={[
										'block rounded-md py-1.5 text-sm hover:bg-navigation-hover/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11',
										layout === 'rail' && 'px-2.5'
									]}
								>
									<span class="block wrap-anywhere">{result.label}</span>
									{#if result.page}
										<span class="block truncate text-xs text-muted-foreground">{result.page}</span>
									{/if}
								</a>
							</li>
						{/each}
					</ul>
				{:else}
					<p class={['py-1.5 text-sm text-muted-foreground', layout === 'rail' && 'px-2.5']}>
						{m.settings_search_empty({ query: query.trim() })}
					</p>
				{/if}
			{:else}
				<nav
					aria-label={m.settings_groups_label()}
					class={layout === 'rail'
						? 'segments space-y-4 [--thumb-fill:var(--navigation-active)] [--thumb-shadow:none]'
						: 'space-y-6'}
					{@attach layout === 'rail' && segments}
				>
					{#each visibleGroups as group (group.id)}
						<div>
							<p
								class={[
									'mb-1 truncate text-xs font-medium text-muted-foreground',
									layout === 'rail' && 'px-2.5'
								]}
							>
								{group.label}
							</p>
							<div class={layout === 'rail' ? 'space-y-0.5' : 'divide-y'}>
								{#each group.destinations as destination (destination.id)}
									{@render destinationLink(destination)}
								{/each}
							</div>
						</div>
					{/each}
				</nav>
			{/if}
		</div>
	{/if}
</div>
