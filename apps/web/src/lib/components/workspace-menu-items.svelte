<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Avatar from '@openpost/ui/components/avatar';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Workspace } from '#lib/api/client.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { workspaceColor } from '#lib/workspace-color.ts';
	import { workspaceInitials } from '#lib/workspace-initials.ts';

	interface Props {
		touchSize?: boolean;
		onSelect?: () => void;
		onCreate?: () => void;
		showLabel?: boolean;
		showSettings?: boolean;
	}

	let {
		touchSize = false,
		onSelect,
		onCreate,
		showLabel = true,
		showSettings = true
	}: Props = $props();
	const itemClass = $derived(touchSize ? 'min-h-11 py-2' : 'py-2');
	const unsavedChanges = getOptionalUnsavedChanges();

	function avatarURL(workspace: Workspace) {
		return getAuthenticatedMediaURL(workspace.avatar_url.trim());
	}

	async function switchWorkspace(workspace: Workspace) {
		if (workspace.id !== workspaceCtx.currentWorkspace?.id) {
			if (unsavedChanges && !(await unsavedChanges.confirmDiscard('workspace-switch'))) return;
			const switched = await workspaceCtx.setWorkspace(workspace);
			if (!switched) return;
		}
		onSelect?.();
	}

	function createWorkspace() {
		onSelect?.();
		onCreate?.();
	}

	function openWorkspaceSettings() {
		onSelect?.();
		goto(resolveAppPath('/settings?tab=general'));
	}
</script>

{#if showLabel}<DropdownMenu.Label>{m.sidebar_switch_workspace()}</DropdownMenu.Label>{/if}
{#each workspaceCtx.workspaces as workspace (workspace.id)}
	{@const current = workspace.id === workspaceCtx.currentWorkspace?.id}
	<DropdownMenu.Item
		class={itemClass}
		aria-current={current ? 'true' : undefined}
		onSelect={() => switchWorkspace(workspace)}
	>
		<Avatar.Root class="size-8 rounded-md" aria-hidden="true">
			{@const imageURL = avatarURL(workspace)}
			{#if imageURL}<Avatar.Image src={imageURL} alt="" />{/if}
			<!-- Bits matches typeahead against the row's textContent. -->
			<Avatar.Fallback
				data-initials={workspaceInitials(workspace.name)}
				class="rounded-md bg-muted text-xs before:content-[attr(data-initials)]"
			/>
			<Avatar.Badge class="ring-popover" style={`background-color: ${workspaceColor(workspace)}`} />
		</Avatar.Root>
		<span class="min-w-0 flex-1 leading-snug wrap-anywhere" class:font-semibold={current}>
			<bdi>{workspace.name}</bdi>
		</span>
		{#if current}
			<ThemeIcon role="check" class="size-4 shrink-0 text-primary" />
		{/if}
	</DropdownMenu.Item>
{/each}
{#if workspaceCtx.workspaces.length === 0}
	<DropdownMenu.Item disabled class={touchSize ? 'min-h-11' : ''}>
		{m.sidebar_no_workspaces()}
	</DropdownMenu.Item>
{/if}
{#if onCreate || showSettings}
	<DropdownMenu.Separator />
{/if}
{#if onCreate}
	<DropdownMenu.Item class={touchSize ? 'min-h-11' : ''} onSelect={createWorkspace}>
		<ThemeIcon role="add" class="size-4 shrink-0 text-muted-foreground" />
		{m.common_create_workspace()}
	</DropdownMenu.Item>
{/if}
{#if showSettings}
	<DropdownMenu.Item class={touchSize ? 'min-h-11' : ''} onSelect={openWorkspaceSettings}>
		<ThemeIcon role="settings" class="size-4 shrink-0 text-muted-foreground" />
		{m.common_workspace_settings()}
	</DropdownMenu.Item>
{/if}
