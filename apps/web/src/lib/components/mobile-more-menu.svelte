<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { tick } from 'svelte';
	import {
		isConfinedApprover,
		isNavigationItemAvailable,
		primaryNavigation
	} from '#lib/app-navigation.ts';
	import { navigationIcon, navigationLabel } from '#lib/navigation-presentation.ts';
	import { formatUnreadBadge } from '#lib/query/inbox.ts';
	import type { createNavigationCounts } from '#lib/query/navigation-counts.svelte.ts';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import WorkspaceMenuItems from './workspace-menu-items.svelte';
	import AccountPreferencesMenu from './account-preferences-menu.svelte';
	import { commandPalette } from './command-palette/palette-store.svelte';
	const destinations = $derived(
		// Create is the one here people open daily.
		[...primaryNavigation]
			.sort((a, b) => Number(b.id === 'ideate') - Number(a.id === 'ideate'))
			.filter(
				(item) =>
					[
						'analytics',
						'links',
						'ideate',
						'studio',
						'media',
						'workflows',
						'accounts',
						'settings'
					].includes(item.id) && isNavigationItemAvailable(item, workspaceCtx.currentWorkspace)
			)
	);
	const confined = $derived(isConfinedApprover(workspaceCtx.currentWorkspace));
	let {
		counts,
		onNavigate
	}: { counts: ReturnType<typeof createNavigationCounts>; onNavigate: () => void } = $props();

	let section = $state<'main' | 'workspace' | 'profile'>('main');
	let backItem = $state<HTMLDivElement | null>(null);
	let workspaceItem = $state<HTMLDivElement | null>(null);
	let profileItem = $state<HTMLDivElement | null>(null);

	async function openSection(next: 'workspace' | 'profile') {
		section = next;
		await tick();
		backItem?.focus();
	}

	async function goBack() {
		const previous = section;
		section = 'main';
		await tick();
		(previous === 'workspace' ? workspaceItem : profileItem)?.focus();
	}
</script>

{#if section !== 'main'}
	<DropdownMenu.Item
		class="min-h-11 gap-3"
		bind:ref={backItem}
		closeOnSelect={false}
		onSelect={goBack}
		><ThemeIcon role="chevron-left" class="size-4" />{m.common_back()}</DropdownMenu.Item
	>
	<DropdownMenu.Separator />
{/if}
{#if section === 'workspace'}
	<WorkspaceMenuItems touchSize onSelect={onNavigate} />
{:else if section === 'profile'}
	<AccountPreferencesMenu {onNavigate} />
{:else}
	{#if !confined}
		<DropdownMenu.Item
			class="min-h-11 gap-3"
			onSelect={() => {
				onNavigate();
				commandPalette.open();
			}}><ThemeIcon role="search" class="size-4" />{m.command_palette_open()}</DropdownMenu.Item
		>
		<DropdownMenu.Separator />
	{/if}
	{#each destinations.filter((item) => item.id !== 'ideate' || workspaceCtx.currentWorkspace?.can_edit) as item (item.id)}
		{@const count = counts.count(item.id)}
		<DropdownMenu.Item
			class="min-h-11 gap-3"
			aria-label={count ? counts.label(item.id) : undefined}
			onclick={() => {
				onNavigate();
				goto(resolveAppPath(counts.href(item)));
			}}
			><ThemeIcon role={navigationIcon(item.id)} class="size-4" />{navigationLabel(
				item.id
			)}{#if count}<span class="ms-auto text-xs font-medium tabular-nums" aria-hidden="true"
					>{formatUnreadBadge(count)}</span
				>{/if}</DropdownMenu.Item
		>
	{/each}
	<DropdownMenu.Separator />
	<DropdownMenu.Item
		class="min-h-11 gap-3"
		bind:ref={workspaceItem}
		closeOnSelect={false}
		onSelect={() => openSection('workspace')}
		><ThemeIcon role="workspace" class="size-4" />{m.settings_workspace()}<ThemeIcon
			role="chevron-right"
			class="ms-auto size-4"
		/></DropdownMenu.Item
	>
	<DropdownMenu.Item
		class="min-h-11 gap-3"
		bind:ref={profileItem}
		closeOnSelect={false}
		onSelect={() => openSection('profile')}
		><ThemeIcon role="user" class="size-4" />{m.common_profile()}<ThemeIcon
			role="chevron-right"
			class="ms-auto size-4"
		/></DropdownMenu.Item
	>
{/if}
