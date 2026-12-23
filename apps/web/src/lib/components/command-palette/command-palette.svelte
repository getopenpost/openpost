<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { MediaQuery } from 'svelte/reactivity';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as Command from '@openpost/ui/components/command';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { createAppCommandProvider } from './app-commands';
	import { registerPostCommands } from './recent-posts-commands.svelte';
	import { paletteScore } from './palette-score';
	import QuickNote from '#lib/scratchpad/quick-note.svelte';
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { postLabel } from './post-commands';
	import {
		commandPalette,
		registerCommandProvider,
		type CommandPaletteItem
	} from './palette-store.svelte';

	interface Props {
		shellDialogs: boolean;
		isInstanceAdmin: boolean;
		showHostedBilling: boolean;
	}

	let { shellDialogs, isInstanceAdmin, showHostedBilling }: Props = $props();

	const unsavedChanges = getOptionalUnsavedChanges();
	const appCommands = createAppCommandProvider({
		shellDialogs: () => shellDialogs,
		isInstanceAdmin: () => isInstanceAdmin,
		// The edition does not change while the app runs.
		// svelte-ignore state_referenced_locally
		showHostedBilling,
		unsavedChanges
	});
	$effect(() => registerCommandProvider('app', appCommands));
	let planOpen = $state(false);
	let draftToPlan = $state<PlannableDraft | null>(null);
	const postSearch = registerPostCommands((post) => {
		draftToPlan = {
			id: post.id,
			workspaceId: workspaceCtx.currentWorkspace?.id ?? '',
			revision: post.revision ?? 0,
			title: postLabel(post, m.common_untitled_post()),
			scheduledAt: post.scheduled_at ?? ''
		};
		planOpen = true;
	});

	const compact = new MediaQuery('max-width: 24rem');
	const placeholder = $derived(
		commandPalette.planningDraft
			? m.command_palette_plan_draft_search()
			: compact.current
				? m.command_palette_compact()
				: m.command_palette_placeholder()
	);
	const allGroups = $derived(commandPalette.isOpen ? commandPalette.groups() : []);
	const searching = $derived(Boolean(commandPalette.query.trim()));
	const recent = $derived(
		searching || commandPalette.planningDraft ? [] : commandPalette.recentItems(allGroups)
	);
	const openingOrder = (id: string) => (id === 'create' ? 0 : id === 'posts' ? 1 : 2);
	// It opens short: recent commands, the main ones, then drafts. Searching reaches everything.
	const groups = $derived.by(() => {
		if (commandPalette.planningDraft) return allGroups.filter((group) => group.id === 'posts');
		if (searching) return allGroups;
		const shown = new Set(recent.map((item) => item.id));
		return allGroups
			.map((group) => ({
				...group,
				items: group.items.filter((item) => !item.searchOnly && !shown.has(item.id))
			}))
			.filter((group) => group.items.length > 0)
			.sort((a, b) => openingOrder(a.id) - openingOrder(b.id));
	});

	function searchTerms(item: CommandPaletteItem): string[] {
		return [item.label, item.context ?? '', ...(item.keywords ?? [])].filter(Boolean);
	}

	// Score the label first, then context and keywords: item values are ids, not copy.
	function filter(_value: string, search: string, keywords?: string[]) {
		return keywords?.length ? paletteScore(search, keywords) : 0;
	}

	function run(item: CommandPaletteItem) {
		void commandPalette.run(item);
	}

	let input = $state<HTMLInputElement | null>(null);

	function leaveDraftPicker(event: Event) {
		event.preventDefault();
		commandPalette.planningDraft = false;
		commandPalette.query = '';
	}

	function onInputKeydown(event: KeyboardEvent) {
		if (event.key !== 'Backspace' || commandPalette.query || !commandPalette.planningDraft) return;
		leaveDraftPicker(event);
	}

	// Focus the search at once so keys typed right after ⌘K land in it.
	function focusSearch(event: Event) {
		event.preventDefault();
		input?.focus();
	}

	function onOpenChange(open: boolean) {
		if (!open) commandPalette.close();
	}
</script>

{#snippet row(item: CommandPaletteItem, valuePrefix: string)}
	<Command.Item
		value={`${valuePrefix}${item.id}`}
		keywords={searchTerms(item)}
		disabled={item.disabled}
		onSelect={() => run(item)}
		class="min-h-10 gap-3 data-[disabled=true]:text-muted-foreground data-[disabled=true]:opacity-100 data-selected:font-medium [&>.cn-command-item-indicator]:hidden [@media(pointer:coarse)]:min-h-11"
		data-testid="command-palette-item"
		data-command-id={item.id}
	>
		{#if item.icon}
			<ThemeIcon role={item.icon} class="size-4 shrink-0 text-muted-foreground" />
		{:else}
			<span class="size-4 shrink-0" aria-hidden="true"></span>
		{/if}
		<span class="flex min-w-0 flex-1 flex-col">
			<span class="flex min-w-0 flex-wrap items-baseline gap-x-3 sm:flex-nowrap">
				<span class="min-w-0 truncate">{item.label}</span>
				{#if item.context && !item.label.startsWith(`${item.context} `)}
					<span
						class="ms-auto truncate text-xs font-normal text-muted-foreground sm:max-w-[45%] sm:shrink-0"
						>{item.context}</span
					>
				{/if}
			</span>
			{#if item.disabled && item.reason}
				<span class="text-xs text-muted-foreground">{item.reason}</span>
			{/if}
		</span>
		{#if item.shortcut}
			<Command.Shortcut class="shrink-0 text-xs font-normal tracking-normal"
				>{formatShortcut(item.shortcut)}</Command.Shortcut
			>
		{:else}
			<kbd
				aria-hidden="true"
				class="hidden shrink-0 rounded border border-foreground/15 bg-background px-1.5 font-sans text-xs font-normal text-muted-foreground sm:group-data-selected/command-item:inline-block"
				>{item.enterLabel ? `${item.enterLabel} ` : ''}{formatShortcut('enter')}</kbd
			>
		{/if}
	</Command.Item>
{/snippet}

<Dialog.Root bind:open={commandPalette.isOpen} {onOpenChange}>
	<Dialog.Content
		onOpenAutoFocus={focusSearch}
		onEscapeKeydown={(event) => {
			if (commandPalette.planningDraft) leaveDraftPicker(event);
		}}
		overlayProps={{ class: 'bg-black/40 animate-none! transition-none!' }}
		class="top-4 w-[min(36rem,calc(100vw-1rem))] max-w-none translate-y-0 animate-none! gap-0 overflow-hidden bg-popover p-0 shadow-xl transition-none! sm:top-[max(1rem,12dvh)] sm:w-[min(36rem,calc(100vw-2rem))] sm:max-w-none sm:[&_[data-slot=dialog-close]]:top-3"
		data-testid="command-palette"
	>
		<Dialog.Title class="sr-only">{m.command_palette_title()}</Dialog.Title>
		<Dialog.Description class="sr-only">{m.command_palette_description()}</Dialog.Description>
		<Command.Root
			{filter}
			label={placeholder}
			loop
			class="min-w-0 rounded-none bg-popover p-0 [&_[data-slot=command-input-wrapper]]:pe-14"
		>
			<Command.Input
				bind:value={commandPalette.query}
				bind:ref={input}
				{placeholder}
				onkeydown={onInputKeydown}
				class="text-sm"
				data-testid="command-palette-input"
			/>
			<Command.List
				aria-label={m.command_palette_title()}
				class="max-h-[min(25rem,calc(100dvh-10rem))] overscroll-contain px-1 pb-1 [@media(pointer:coarse)]:max-h-[min(24.5rem,calc(100dvh-10rem))]"
			>
				<!-- Share one listbox node so Bits can rank groups and announce the active option. -->
				{#snippet child({ props })}
					<CommandPrimitive.Viewport {...props}>
						<Command.Empty class="py-8 text-sm text-muted-foreground">
							{postSearch.searching
								? m.command_palette_searching_posts()
								: commandPalette.planningDraft
									? m.command_palette_no_drafts()
									: postSearch.failed
										? m.command_palette_posts_failed()
										: m.scratchpad_no_results()}
						</Command.Empty>
						{#if recent.length > 0}
							<Command.Group heading={m.command_palette_group_recent()} value="recent">
								{#each recent as item (item.id)}
									{@render row(item, 'recent:')}
								{/each}
							</Command.Group>
						{/if}
						{#each groups as group (group.id)}
							<Command.Group heading={group.heading} value={`group:${group.id}`}>
								{#each group.items as item (item.id)}
									{@render row(item, '')}
								{/each}
							</Command.Group>
						{/each}
					</CommandPrimitive.Viewport>
				{/snippet}
			</Command.List>
		</Command.Root>
	</Dialog.Content>
</Dialog.Root>

<PlanDraftDialog
	bind:open={planOpen}
	draft={draftToPlan}
	timeZone={workspaceCtx.settings.timezone || 'UTC'}
/>

{#if shellDialogs && workspaceCtx.currentWorkspace?.can_edit}<QuickNote />{/if}
