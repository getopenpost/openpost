<script lang="ts">
	import type { Workspace } from '#lib/api/client.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceColor } from '#lib/workspace-color.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { Snippet } from 'svelte';
	import type { CalendarFilters, StatusFilter } from './calendar-filters.svelte.ts';
	import { platformLabel, type CalendarAccount } from './calendar-item.ts';

	let {
		filters,
		workspaces,
		workspaceId,
		platforms,
		accounts,
		labelled
	}: {
		filters: CalendarFilters;
		workspaces: Workspace[];
		/** The open workspace, shown until others are picked. */
		workspaceId: string;
		platforms: string[];
		accounts: CalendarAccount[];
		/** Drops the word, never the name, where the row is tight. */
		labelled: boolean;
	} = $props();

	let trigger = $state<HTMLElement | null>(null);
	let content = $state<HTMLElement | null>(null);

	const statuses = $derived<{ value: StatusFilter; label: string }[]>([
		{ value: 'all', label: m.common_all_posts() },
		{ value: 'draft', label: m.common_drafts() },
		{ value: 'scheduled', label: m.calendar_status_scheduled() },
		{ value: 'published', label: m.calendar_status_published() },
		{ value: 'failed', label: m.activity_status_failed() }
	]);
	const statusLabel = $derived(statuses.find(({ value }) => value === filters.status)?.label ?? '');
	const shownWorkspaceIds = $derived(filters.workspaceIds ?? [workspaceId]);
	const everyWorkspace = $derived(shownWorkspaceIds.length === workspaces.length);
	const workspaceLabel = $derived(
		everyWorkspace
			? m.common_all_workspaces()
			: shownWorkspaceIds.length === 1
				? (workspaces.find(({ id }) => id === shownWorkspaceIds[0])?.name ??
					m.calendar_unknown_workspace())
				: m.calendar_workspace_count({ count: shownWorkspaceIds.length })
	);
</script>

{#snippet field(name: string, value: string, width: string, options: Snippet)}
	<div class="space-y-1">
		<p class="text-xs font-medium text-muted-foreground">{name}</p>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline" class="w-full justify-between">
						<span class="truncate">{value}</span>
						<ThemeIcon role="chevron-down" class="size-3.5 text-muted-foreground" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class={width} align="end">
				<DropdownMenu.Label>{name}</DropdownMenu.Label>
				{@render options()}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
{/snippet}

{#snippet workspaceOptions()}
	<DropdownMenu.CheckboxItem
		checked={everyWorkspace}
		onCheckedChange={() =>
			(filters.workspaceIds = everyWorkspace ? null : workspaces.map(({ id }) => id))}
		>{m.common_all_workspaces()}</DropdownMenu.CheckboxItem
	>
	<DropdownMenu.Separator />
	{#each workspaces as workspace (workspace.id)}
		<DropdownMenu.CheckboxItem
			checked={shownWorkspaceIds.includes(workspace.id)}
			onCheckedChange={() => filters.toggleWorkspace(workspace.id, workspaceId)}
			class="gap-2"
		>
			<span
				class="size-2 shrink-0 rounded-full"
				style:background-color={workspaceColor(workspace)}
				aria-hidden="true"
			></span>
			<span class="truncate">{workspace.name}</span>
		</DropdownMenu.CheckboxItem>
	{/each}
{/snippet}

{#snippet platformOptions()}
	<DropdownMenu.RadioGroup bind:value={filters.platform}>
		<DropdownMenu.RadioItem value="all">{m.common_all_networks()}</DropdownMenu.RadioItem>
		{#each platforms as platform (platform)}
			<DropdownMenu.RadioItem value={platform} class="gap-2">
				<PlatformIcon {platform} class="size-4" />
				<span>{platformLabel(platform)}</span>
			</DropdownMenu.RadioItem>
		{/each}
	</DropdownMenu.RadioGroup>
{/snippet}

{#snippet statusOptions()}
	<DropdownMenu.RadioGroup bind:value={filters.status}>
		{#each statuses as status (status.value)}
			<DropdownMenu.RadioItem value={status.value}>{status.label}</DropdownMenu.RadioItem>
		{/each}
	</DropdownMenu.RadioGroup>
{/snippet}

{#snippet accountOptions()}
	<DropdownMenu.CheckboxItem
		checked={filters.accountIds === null}
		onCheckedChange={() => (filters.accountIds = null)}
		>{m.common_all_accounts()}</DropdownMenu.CheckboxItem
	>
	<DropdownMenu.Separator />
	{#each accounts as account (account.id)}
		<DropdownMenu.CheckboxItem
			checked={filters.accountIds === null || filters.accountIds.includes(account.id)}
			onCheckedChange={() =>
				filters.toggleAccount(
					account.id,
					accounts.map(({ id }) => id)
				)}
			class="min-h-11 gap-2"
		>
			<SocialAccountAvatar
				name={account.label}
				platform={account.platform}
				avatarUrl={account.avatarUrl}
				size="sm"
			/><span class="truncate">{account.label}</span>
		</DropdownMenu.CheckboxItem>
	{/each}
{/snippet}

<Popover.Root>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} bind:ref={trigger} variant="ghost" size="sm" class="gap-1.5">
				<ThemeIcon role="filter" class="size-4" />
				<span class={labelled ? undefined : 'sr-only'}>{m.common_filters()}</span>
				{#if filters.count}<span
						class="rounded-sm bg-accent px-1.5 text-xs text-accent-foreground tabular-nums"
						>{filters.count}</span
					>{/if}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		bind:ref={content}
		align="end"
		class="w-72 space-y-2.5"
		onOpenAutoFocus={(event) => {
			// Keep a choice made while the popover's opening animation finishes.
			event.preventDefault();
			if (document.activeElement === trigger) content?.querySelector('button')?.focus();
		}}
	>
		{#if workspaces.length > 1}
			{@render field(m.common_workspaces(), workspaceLabel, 'w-60', workspaceOptions)}
		{/if}
		{@render field(
			m.calendar_platform_filter(),
			filters.platform === 'all' ? m.common_all_networks() : platformLabel(filters.platform),
			'w-52',
			platformOptions
		)}
		{@render field(m.common_status(), statusLabel, 'w-48', statusOptions)}
		{@render field(
			m.common_accounts(),
			filters.accountIds === null
				? m.common_all_accounts()
				: `${m.common_accounts()} (${filters.accountIds.length})`,
			'w-64',
			accountOptions
		)}
		{#if filters.count}
			<Button variant="ghost" size="sm" class="w-full" onclick={() => filters.clear()}
				>{m.common_clear_filters()}</Button
			>
		{/if}
	</Popover.Content>
</Popover.Root>
