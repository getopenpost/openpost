<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { tick } from 'svelte';
	import {
		isConfinedApprover,
		isNavigationItemAvailable,
		primaryNavigation,
		type PrimaryNavigationItem
	} from '#lib/app-navigation.ts';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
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
	let { onNavigate }: { onNavigate: () => void } = $props();

	function itemIcon(id: PrimaryNavigationItem['id']): ThemeIconRole {
		switch (id) {
			case 'analytics':
				return 'analytics';
			case 'links':
				return 'link';
			case 'ideate':
				return 'sparkles';
			case 'studio':
				return 'editors';
			case 'media':
				return 'media';
			case 'workflows':
				return 'repeat';
			case 'accounts':
				return 'organization';
			default:
				return 'settings';
		}
	}

	function itemLabel(id: PrimaryNavigationItem['id']) {
		switch (id) {
			case 'analytics':
				return m.common_analytics();
			case 'links':
				return m.compose_ai_context_links();
			case 'ideate':
				return m.common_create();
			case 'studio':
				return m.nav_studio();
			case 'media':
				return m.common_media();
			case 'workflows':
				return m.nav_automations();
			case 'accounts':
				return m.common_accounts();
			default:
				return m.common_settings();
		}
	}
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
		<DropdownMenu.Item
			class="min-h-11 gap-3"
			onclick={() => {
				onNavigate();
				goto(resolveAppPath(item.href));
			}}
			><ThemeIcon role={itemIcon(item.id)} class="size-4" />{itemLabel(item.id)}</DropdownMenu.Item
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
