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
	import { registerDraftCommands } from './draft-commands.svelte';
	import { registerFoundCommands } from './found-commands.svelte';
	import FindingContent from '#lib/search/finding-content.svelte';
	import { rankGroups } from './palette-score';
	import QuickNote from '#lib/scratchpad/quick-note.svelte';
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { postLabel } from './post-commands';
	import {
		commandPalette,
		registerCommandProvider,
		type CommandPaletteGroup,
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
	const drafts = registerDraftCommands((post) => {
		draftToPlan = {
			id: post.id,
			workspaceId: workspaceCtx.currentWorkspace?.id ?? '',
			revision: post.revision ?? 0,
			title: postLabel(post, m.common_untitled_post()),
			scheduledAt: post.scheduled_at ?? ''
		};
		planOpen = true;
	});

	// The row someone moved to, for as long as the text it was picked for. The list library goes
	// back to the first row whenever a row is added; this keeps the choice instead.
	let chosen = $state.raw({ query: '', id: '' });
	const chosenId = $derived(chosen.query === commandPalette.query ? chosen.id : '');
	let firstId = $state('');
	let moving = false;
	const found = registerFoundCommands(() => chosenId);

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
		const available = commandPalette.planningDraft
			? allGroups.filter((group) => group.id === 'posts')
			: allGroups;
		if (found.active)
			return topRows(rankGroups(available, commandPalette.query, searchTerms, looseMatchFloor));
		if (searching) return rankGroups(available, commandPalette.query, searchTerms);
		if (commandPalette.planningDraft) return available;
		const shown = new Set(recent.map((item) => item.id));
		return allGroups
			.map((group) => ({
				...group,
				items: group.items.filter((item) => !item.searchOnly && !shown.has(item.id))
			}))
			.filter((group) => group.items.length > 0)
			.sort((a, b) => openingOrder(a.id) - openingOrder(b.id));
	});

	// Beside what the workspace holds, commands keep the best few and drop scattered letters.
	const looseMatchFloor = 0.04;
	const commandRows = 6;
	function topRows(ranked: CommandPaletteGroup[]): CommandPaletteGroup[] {
		let left = commandRows;
		return ranked.flatMap((group) => {
			const items = group.items.slice(0, left);
			left -= items.length;
			return items.length ? [{ ...group, items }] : [];
		});
	}

	const rowIds = $derived(
		new Set([
			...recent.map(({ id }) => `recent:${id}`),
			...groups.flatMap(({ items }) => items.map(({ id }) => id)),
			...found.groups.flatMap(({ items }) => items.map(({ id }) => id)),
			...(found.seeAll ? [found.seeAll.id] : [])
		])
	);
	const selectedId = $derived(rowIds.has(chosenId) ? chosenId : firstId);
	function select(id: string) {
		if (moving) chosen = { query: commandPalette.query, id };
		firstId = id;
	}

	function searchTerms(item: CommandPaletteItem): string[] {
		return [item.label, item.context ?? '', ...(item.keywords ?? [])].filter(Boolean);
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

	/** An arrow key chooses the row it lands on, even when that row was already selected. */
	function endMove(event: KeyboardEvent) {
		moving = false;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp')
			chosen = { query: commandPalette.query, id: selectedId };
	}

	function onInputKeydown(event: KeyboardEvent) {
		// Before any row is there, Enter still opens the full search.
		if (event.key === 'Enter' && !event.isComposing && found.active && !rowIds.size) {
			event.preventDefault();
			const query = commandPalette.query.trim();
			commandPalette.close();
			void found.openAll(query);
			return;
		}
		if (event.key !== 'Backspace' || commandPalette.query || !commandPalette.planningDraft) return;
		leaveDraftPicker(event);
	}

	// The phone keyboard covers the page instead of shrinking it, so the list scrolls clear of it.
	let keyboardHeight = $state(0);
	$effect(() => {
		const viewport = window.visualViewport;
		if (!commandPalette.isOpen || !viewport) return;
		const measure = () => {
			keyboardHeight = Math.max(0, Math.round(window.innerHeight - viewport.height));
		};
		measure();
		viewport.addEventListener('resize', measure);
		return () => viewport.removeEventListener('resize', measure);
	});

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
		{#if item.finding}
			<FindingContent finding={item.finding} timeZone={workspaceCtx.settings.timezone || 'UTC'} />
		{:else}
			{#if item.icon}
				<ThemeIcon role={item.icon} class="size-4 shrink-0 text-muted-foreground" />
			{:else}
				<span class="size-4 shrink-0" aria-hidden="true"></span>
			{/if}
			{@render label(item)}
		{/if}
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

{#snippet label(item: CommandPaletteItem)}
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
{/snippet}

<Dialog.Root bind:open={commandPalette.isOpen} {onOpenChange}>
	<Dialog.Content
		mobileLayout="fullscreen"
		onOpenAutoFocus={focusSearch}
		onEscapeKeydown={(event) => {
			if (commandPalette.planningDraft) leaveDraftPicker(event);
		}}
		overlayProps={{ class: 'bg-black/40 animate-none! transition-none!' }}
		class="animate-none! gap-0 overflow-hidden bg-popover p-0 pt-[env(safe-area-inset-top)] shadow-xl transition-none! sm:top-[max(1rem,10dvh)] sm:w-[min(40rem,calc(100vw-2rem))] sm:max-w-none sm:translate-y-0 sm:pt-0 sm:[&_[data-slot=dialog-close]]:top-3"
		style={`--keyboard-height: ${keyboardHeight}px`}
		data-testid="command-palette"
		onkeydowncapture={() => (moving = true)}
		onkeydown={endMove}
		onpointermovecapture={() => (moving = true)}
		onpointermove={() => (moving = false)}
	>
		<Dialog.Title class="sr-only">{m.command_palette_title()}</Dialog.Title>
		<Dialog.Description class="sr-only">{m.command_palette_description()}</Dialog.Description>
		<Command.Root
			bind:value={() => selectedId, select}
			shouldFilter={false}
			label={placeholder}
			loop
			class="h-full min-w-0 rounded-none bg-popover p-0 [&_[data-slot=command-input-wrapper]]:pe-14"
		>
			<Command.Input
				bind:value={commandPalette.query}
				bind:ref={input}
				{placeholder}
				onkeydown={onInputKeydown}
				class="text-base sm:text-sm"
				data-testid="command-palette-input"
			/>
			<Command.List
				aria-label={m.command_palette_title()}
				class="max-h-none min-h-0 flex-1 overscroll-contain px-1 pb-[max(0.25rem,var(--keyboard-height),env(safe-area-inset-bottom))] sm:max-h-[min(30rem,calc(100dvh-10rem))] sm:pb-1"
			>
				<!-- Share one listbox node so Bits can announce the active option. -->
				{#snippet child({ props })}
					<CommandPrimitive.Viewport {...props}>
						{#if !found.active}
							<Command.Empty class="py-8 text-sm text-muted-foreground">
								{drafts.searching
									? m.command_palette_searching_posts()
									: drafts.failed
										? m.command_palette_posts_failed()
										: commandPalette.planningDraft
											? m.command_palette_no_drafts()
											: m.scratchpad_no_results()}
							</Command.Empty>
						{/if}
						{#if recent.length > 0}
							<Command.Group heading={m.command_palette_group_recent()} value="recent">
								{#each recent as item (item.id)}
									{@render row(item, 'recent:')}
								{/each}
							</Command.Group>
						{/if}
						{#each [...groups, ...found.groups] as group (group.id)}
							<Command.Group heading={group.heading} value={`group:${group.id}`}>
								{#each group.items as item (item.id)}
									{@render row(item, '')}
								{/each}
							</Command.Group>
						{/each}
						{#if found.seeAll}
							<div class="mt-1 border-t pt-1">{@render row(found.seeAll, '')}</div>
						{/if}
						<p
							role="status"
							class="px-3 text-xs text-muted-foreground not-empty:py-2.5"
							dir="auto"
							data-testid="command-palette-note"
						>
							{found.note}
						</p>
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
