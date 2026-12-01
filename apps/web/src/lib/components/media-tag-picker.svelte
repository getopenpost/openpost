<!--
	Tag combobox for one or several media items: type to filter, Enter to toggle,
	and "Create tag" when the name is new. Used wherever tags are assigned so
	organizing never needs a separate tag manager.
-->
<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Command from '#lib/components/ui/command/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { cn } from '#lib/utils.ts';

	let {
		tags,
		selectedIds = [],
		mixedIds = [],
		canEdit = false,
		label = m.media_add_tag(),
		variant = 'outline',
		class: className = '',
		onToggle,
		onCreate
	}: {
		tags: MediaTag[];
		/** Tags every target item has. */
		selectedIds?: string[];
		/** Tags only some of several target items have. */
		mixedIds?: string[];
		canEdit?: boolean;
		label?: string;
		variant?: 'outline' | 'ghost';
		class?: string;
		onToggle: (tagId: string, selected: boolean) => void | Promise<boolean | void>;
		onCreate?: (name: string) => void | Promise<boolean | void>;
	} = $props();

	let open = $state(false);
	let search = $state('');
	let busy = $state('');

	const query = $derived(search.trim());
	const exactMatch = $derived(
		tags.some((tag) => tag.name.localeCompare(query, undefined, { sensitivity: 'accent' }) === 0)
	);
	const canCreate = $derived(Boolean(canEdit && onCreate && query && !exactMatch));

	function setOpen(next: boolean): void {
		open = next;
		if (!next) search = '';
	}

	async function toggle(tag: MediaTag): Promise<void> {
		if (busy) return;
		busy = tag.id;
		try {
			await onToggle(tag.id, !selectedIds.includes(tag.id));
		} finally {
			busy = '';
		}
	}

	async function create(): Promise<void> {
		if (!canCreate || busy || !onCreate) return;
		busy = 'create';
		const name = query;
		try {
			await onCreate(name);
			search = '';
		} finally {
			busy = '';
		}
	}
</script>

<Popover.Root {open} onOpenChange={setOpen}>
	<Popover.Trigger disabled={!canEdit}>
		{#snippet child({ props })}
			<Button {...props} {variant} size="sm" class={cn('rounded-full px-2.5', className)}>
				<ThemeIcon role="tag" class="size-3.5" />
				{label}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="start" class="w-72 p-0">
		<Command.Root shouldFilter>
			<Command.Input
				bind:value={search}
				placeholder={m.media_tag_search_or_create()}
				aria-label={m.media_tag_search_or_create()}
			/>
			<Command.List class="max-h-64">
				<Command.Empty>
					{tags.length === 0 && !canCreate ? m.media_no_tags() : m.media_tag_no_match()}
				</Command.Empty>
				{#if tags.length > 0}
					<Command.Group>
						{#each tags as tag (tag.id)}
							{@const selected = selectedIds.includes(tag.id)}
							{@const mixed = !selected && mixedIds.includes(tag.id)}
							<Command.Item
								value={`tag:${tag.id}`}
								keywords={[tag.name]}
								disabled={Boolean(busy)}
								aria-checked={mixed ? 'mixed' : selected}
								onSelect={() => void toggle(tag)}
							>
								<span
									class={cn(
										'flex size-4 shrink-0 items-center justify-center rounded-sm border',
										selected || mixed
											? 'border-primary bg-primary text-primary-foreground'
											: 'border-input'
									)}
									aria-hidden="true"
									data-menu-leading
								>
									{#if busy === tag.id}
										<ProtectedIcon
											icon="loading"
											class="size-3 animate-spin motion-reduce:animate-none"
										/>
									{:else if selected}
										<ThemeIcon role="check" class="size-3" />
									{:else if mixed}
										<span class="h-0.5 w-2 rounded-full bg-current"></span>
									{/if}
								</span>
								<span class="min-w-0 flex-1 truncate">{tag.name}</span>
								<span class="text-xs text-muted-foreground tabular-nums">{tag.item_count}</span>
							</Command.Item>
						{/each}
					</Command.Group>
				{/if}
				{#if canCreate}
					<Command.Group forceMount>
						<Command.Item
							value={`create:${query}`}
							forceMount
							disabled={Boolean(busy)}
							onSelect={() => void create()}
						>
							{#if busy === 'create'}
								<ProtectedIcon
									icon="loading"
									class="size-4 animate-spin motion-reduce:animate-none"
								/>
							{:else}
								<ThemeIcon role="add" class="size-4" />
							{/if}
							<span class="min-w-0 flex-1 truncate"
								>{m.media_tag_create_named({ name: query })}</span
							>
						</Command.Item>
					</Command.Group>
				{/if}
			</Command.List>
		</Command.Root>
		{#if canEdit && onCreate && tags.length === 0 && !query}
			<p class="border-t px-3 py-2 text-xs text-muted-foreground">{m.media_tag_type_to_create()}</p>
		{/if}
	</Popover.Content>
</Popover.Root>
