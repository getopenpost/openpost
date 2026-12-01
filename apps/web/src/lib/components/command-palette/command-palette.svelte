<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import * as Command from '#lib/components/ui/command/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { createAppCommandProvider } from './app-commands';
	import { registerPostCommands } from './recent-posts-commands.svelte';
	import { paletteScore } from './palette-score';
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
	registerPostCommands();

	// bits points aria-controls at a Viewport this palette does not render.
	const listId = 'command-palette-list';
	const groups = $derived(commandPalette.isOpen ? commandPalette.groups() : []);
	const recent = $derived(commandPalette.query.trim() ? [] : commandPalette.recentItems(groups));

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

	// Focus the search at once so keys typed right after ⌘K land in it.
	function focusSearch(event: Event) {
		event.preventDefault();
		input?.focus();
	}

	function onOpenChange(open: boolean) {
		if (!open) commandPalette.close();
	}
</script>

{#snippet row(item: CommandPaletteItem, valuePrefix: string, context: string | undefined)}
	<Command.Item
		value={`${valuePrefix}${item.id}`}
		keywords={searchTerms(item)}
		disabled={item.disabled}
		onSelect={() => run(item)}
		class="min-h-10 gap-3 [@media(pointer:coarse)]:min-h-11"
		data-testid="command-palette-item"
		data-command-id={item.id}
	>
		{#if item.icon}
			<ThemeIcon role={item.icon} class="size-4 shrink-0 text-muted-foreground" />
		{:else}
			<span class="size-4 shrink-0" aria-hidden="true"></span>
		{/if}
		<span class="flex min-w-0 flex-1 flex-col">
			<span class="flex min-w-0 items-baseline gap-2">
				<span class="min-w-0 truncate">{item.label}</span>
				{#if context}
					<span class="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{context}</span>
				{/if}
			</span>
			{#if item.disabled && item.reason}
				<span class="text-xs text-muted-foreground">{item.reason}</span>
			{/if}
		</span>
		{#if item.shortcut}
			<Command.Shortcut class="text-xs tracking-normal"
				>{formatShortcut(item.shortcut)}</Command.Shortcut
			>
		{/if}
	</Command.Item>
{/snippet}

<Dialog.Root bind:open={commandPalette.isOpen} {onOpenChange}>
	<Dialog.Content
		showCloseButton={false}
		onOpenAutoFocus={focusSearch}
		overlayProps={{ class: 'bg-black/40 motion-reduce:animate-none' }}
		class="top-[max(1rem,12dvh)] w-[min(36rem,calc(100vw-1rem))] max-w-none translate-y-0 gap-0 overflow-hidden bg-popover p-0 shadow-xl motion-reduce:animate-none sm:w-[min(36rem,calc(100vw-2rem))] sm:max-w-none"
		data-testid="command-palette"
	>
		<Dialog.Title class="sr-only">{m.command_palette_title()}</Dialog.Title>
		<Dialog.Description class="sr-only">{m.command_palette_description()}</Dialog.Description>
		<Command.Root {filter} loop class="min-w-0 rounded-none bg-popover p-0">
			<Command.Input
				bind:value={commandPalette.query}
				bind:ref={input}
				placeholder={m.command_palette_placeholder()}
				class="text-sm"
				aria-controls={listId}
				data-testid="command-palette-input"
			/>
			<Command.List
				id={listId}
				aria-label={m.command_palette_title()}
				class="max-h-[min(26rem,calc(100dvh-10rem))] px-1 pb-1"
			>
				<Command.Empty class="py-8 text-sm text-muted-foreground">
					{m.command_palette_empty()}
				</Command.Empty>
				{#if recent.length > 0}
					<Command.Group heading={m.command_palette_group_recent()} value="recent">
						{#each recent as item (item.id)}
							{@render row(item, 'recent:', item.context)}
						{/each}
					</Command.Group>
				{/if}
				{#each groups as group (group.id)}
					<Command.Group heading={group.heading} value={`group:${group.id}`}>
						{#each group.items as item (item.id)}
							{@render row(item, '', item.context)}
						{/each}
					</Command.Group>
				{/each}
			</Command.List>
		</Command.Root>
	</Dialog.Content>
</Dialog.Root>
