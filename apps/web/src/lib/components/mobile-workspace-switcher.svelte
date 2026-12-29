<script lang="ts">
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import WorkspaceMenuItems from './workspace-menu-items.svelte';
	import { OnDemand } from '#lib/on-demand.svelte.ts';

	let open = $state(false);
	let createWorkspaceOpen = $state(false);
	const createWorkspaceDialogPart = new OnDemand(
		() => import('./create-workspace-dialog.svelte'),
		() => createWorkspaceOpen,
		() => (createWorkspaceOpen = false)
	);
	const name = $derived(workspaceCtx.currentWorkspace?.name ?? '');
</script>

<!-- The phone top bar names the Workspace; tapping it switches, as the sidebar title does on larger screens. -->
<DropdownMenu.Root bind:open>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<button
				{...props}
				type="button"
				class="-ms-2 flex min-h-11 min-w-0 items-center gap-1 rounded-md px-2 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-muted"
				aria-label={`${m.sidebar_switch_workspace()}: ${name}`}
				data-testid="mobile-workspace-trigger"
			>
				<bdi class="min-w-0 truncate text-sm font-medium">{name}</bdi>
				<ThemeIcon role="chevron-down" class="size-4 shrink-0 text-muted-foreground" />
			</button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.SheetContent>
		<WorkspaceMenuItems
			touchSize
			onSelect={() => (open = false)}
			onCreate={() => (createWorkspaceOpen = true)}
		/>
	</DropdownMenu.SheetContent>
</DropdownMenu.Root>
{#if createWorkspaceDialogPart.component}
	<createWorkspaceDialogPart.component bind:open={createWorkspaceOpen} />
{/if}
