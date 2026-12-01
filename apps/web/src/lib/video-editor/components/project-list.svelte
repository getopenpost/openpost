<script lang="ts" module>
	import type { ProjectListEntry } from '#lib/video-editor/project/project-list.ts';
	import { mergeProps } from 'bits-ui';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';

	/** What a row can do. Each handler is optional; a missing one hides its menu item. */
	export interface ProjectListActions {
		open: (entry: ProjectListEntry) => void;
		rename: (entry: ProjectListEntry, name: string) => Promise<void>;
		settings: (entry: ProjectListEntry) => void;
		duplicate: (entry: ProjectListEntry) => void;
		toggleOffline?: (entry: ProjectListEntry) => void;
		exportFile: (entry: ProjectListEntry) => void;
		moveToCloud?: (entry: ProjectListEntry) => void;
		trash: (entry: ProjectListEntry) => void;
	}
</script>

<script lang="ts">
	/**
	 * One list of projects from every storage: one-line rows with a poster,
	 * aspect, length and age, a quiet storage badge, click to open and a "..."
	 * menu (also the row's context menu). Search and one filter popover appear
	 * once there are more than six projects.
	 */
	import AppSelect from '#lib/components/app-select.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatMediaDuration } from '#lib/media-duration.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ThemeIconRole } from '#lib/themes/contracts.js';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		DEFAULT_PROJECT_LIST_FILTER,
		filterProjectEntries,
		formatRelativeTime,
		PROJECT_FILTER_THRESHOLD,
		projectEntryKey,
		projectResolution,
		type ProjectListFilter,
		type ProjectSort
	} from '#lib/video-editor/project/project-list.ts';
	import { formatProjectAspectRatio } from '#lib/video-editor/project/project-presets.ts';
	import { tick } from 'svelte';

	let {
		entries,
		busyKey,
		actions
	}: {
		entries: ProjectListEntry[];
		/** The row whose operation is running; every row menu waits for it. */
		busyKey: string | null;
		actions: ProjectListActions;
	} = $props();

	interface MenuItem {
		id: string;
		label: string;
		icon: ThemeIconRole;
		destructive?: boolean;
		run: () => void;
	}

	const locale = getLocaleTag();
	const now = Date.now();
	let filter = $state<ProjectListFilter>({ ...DEFAULT_PROJECT_LIST_FILTER });
	let renamingKey = $state<string | null>(null);
	let renameDraft = $state('');
	let renameInput = $state<HTMLInputElement | null>(null);

	const showFilters = $derived(entries.length > PROJECT_FILTER_THRESHOLD);
	const visible = $derived(
		filterProjectEntries(entries, showFilters ? filter : DEFAULT_PROJECT_LIST_FILTER, locale)
	);
	const activeFilterCount = $derived(
		[filter.resolution !== 'all', filter.fps !== 'all', filter.storage !== 'all'].filter(Boolean)
			.length
	);
	const resolutionOptions = $derived([
		{ value: 'all', label: m.video_editor_project_all_resolutions() },
		...[...new Set(entries.map(projectResolution).filter((value) => value !== null))]
			.sort((left, right) => left.localeCompare(right))
			.map((value) => ({ value, label: value }))
	]);
	const fpsOptions = $derived([
		{ value: 'all', label: m.video_editor_project_all_fps() },
		...[...new Set(entries.map((entry) => entry.fps).filter((fps) => fps !== undefined))]
			.sort((left, right) => left - right)
			.map((fps) => ({ value: String(fps), label: `${fps} fps` }))
	]);
	const storageOptions = [
		{ value: 'all', label: m.video_editor_project_all_storage() },
		{ value: 'cloud', label: m.video_editor_storage_badge_cloud() },
		{ value: 'local', label: m.video_editor_storage_device() }
	];
	const sortOptions: { value: ProjectSort; label: string }[] = [
		{ value: 'updated', label: m.video_editor_project_sort_updated() },
		{ value: 'name', label: m.video_editor_project_sort_name() },
		{ value: 'resolution', label: m.video_editor_project_sort_resolution() }
	];

	function menuItems(entry: ProjectListEntry): MenuItem[] {
		const items: MenuItem[] = [
			{
				id: 'open',
				label: m.video_editor_project_open_short(),
				icon: 'arrow-right',
				run: () => actions.open(entry)
			},
			{ id: 'rename', label: m.common_rename(), icon: 'edit', run: () => void startRename(entry) },
			{
				id: 'settings',
				label: m.video_editor_project_settings(),
				icon: 'settings',
				run: () => actions.settings(entry)
			},
			{
				id: 'duplicate',
				label: m.video_editor_project_duplicate(),
				icon: 'copy',
				run: () => actions.duplicate(entry)
			}
		];
		if (entry.storage === 'cloud' && actions.toggleOffline) {
			const toggle = actions.toggleOffline;
			items.push({
				id: 'offline',
				label: entry.offline ? m.video_editor_remove_offline() : m.video_editor_keep_offline(),
				icon: entry.offline ? 'delete' : 'download',
				run: () => toggle(entry)
			});
		}
		items.push({
			id: 'export',
			label: m.video_editor_project_export_file(),
			icon: 'download',
			run: () => actions.exportFile(entry)
		});
		if (entry.storage === 'local' && actions.moveToCloud) {
			const move = actions.moveToCloud;
			items.push({
				id: 'move',
				label: m.video_editor_project_move_to_openpost(),
				icon: 'upload',
				run: () => move(entry)
			});
		}
		items.push({
			id: 'trash',
			label: m.video_editor_project_move_to_trash(),
			icon: 'delete',
			destructive: true,
			run: () => actions.trash(entry)
		});
		return items;
	}

	function metadata(entry: ProjectListEntry): string {
		const parts: string[] = [];
		if (entry.width && entry.height)
			parts.push(formatProjectAspectRatio(entry.width, entry.height));
		if (entry.duration !== undefined) parts.push(formatMediaDuration(entry.duration));
		parts.push(formatRelativeTime(entry.updatedAt, now, locale));
		return parts.join(' · ');
	}

	function badge(entry: ProjectListEntry): string {
		if (entry.storage === 'local') return m.video_editor_storage_device();
		return entry.offline
			? m.video_editor_storage_badge_offline()
			: m.video_editor_storage_badge_cloud();
	}

	function posterStyle(entry: ProjectListEntry): string {
		const width = entry.width ?? 16;
		const height = entry.height ?? 9;
		const scale = Math.min(4 / width, 2.5 / height);
		return `width: ${width * scale}rem; height: ${height * scale}rem;`;
	}

	async function startRename(entry: ProjectListEntry): Promise<void> {
		renamingKey = projectEntryKey(entry);
		renameDraft = entry.name;
		await tick();
		renameInput?.focus();
		renameInput?.select();
	}

	async function commitRename(entry: ProjectListEntry): Promise<void> {
		if (renamingKey !== projectEntryKey(entry)) return;
		const name = renameDraft.trim();
		renamingKey = null;
		if (name && name !== entry.name) await actions.rename(entry, name);
	}
</script>

{#if showFilters}
	<div class="mb-3 flex items-center gap-2">
		<div class="relative min-w-0 flex-1">
			<ThemeIcon
				role="search"
				class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-[var(--video-editor-muted)]"
			/>
			<Input
				type="search"
				bind:value={filter.query}
				aria-label={m.video_editor_project_search()}
				placeholder={m.video_editor_project_search()}
				class="ps-9"
			/>
		</div>
		<Popover.Root>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline">
						<ThemeIcon role="filter" class="size-4" />
						{m.video_editor_projects_filters()}
						{#if activeFilterCount > 0}<span class="tabular-nums">({activeFilterCount})</span>{/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content class="video-editor-theme grid w-72 gap-3" align="end">
				{#each [{ key: 'resolution', label: m.video_editor_project_filter_resolution(), options: resolutionOptions }, { key: 'fps', label: m.video_editor_project_filter_fps(), options: fpsOptions }, { key: 'storage', label: m.video_editor_project_filter_storage(), options: storageOptions }, { key: 'sort', label: m.video_editor_project_sort(), options: sortOptions }] as field (field.key)}
					<div class="grid gap-1">
						<label for={`project-filter-${field.key}`} class="text-sm font-medium"
							>{field.label}</label
						>
						<AppSelect
							id={`project-filter-${field.key}`}
							value={filter[field.key as 'resolution' | 'fps' | 'storage' | 'sort']}
							options={field.options}
							onValueChange={(value) => {
								if (field.key === 'resolution') filter.resolution = value;
								else if (field.key === 'fps') filter.fps = value;
								else if (field.key === 'storage')
									filter.storage = value === 'cloud' || value === 'local' ? value : 'all';
								else if (value === 'updated' || value === 'name' || value === 'resolution')
									filter.sort = value;
							}}
						/>
					</div>
				{/each}
			</Popover.Content>
		</Popover.Root>
	</div>
{/if}

{#if visible.length === 0}
	<div class="py-10 text-center">
		<p class="text-sm text-[var(--video-editor-muted)]" role="status">
			{m.video_editor_projects_no_match()}
		</p>
		<Button
			class="mt-3"
			variant="outline"
			onclick={() => (filter = { ...DEFAULT_PROJECT_LIST_FILTER })}>{m.media_clear_search()}</Button
		>
	</div>
{:else}
	<ul
		class="divide-y divide-[var(--video-editor-border)] border-y border-[var(--video-editor-border)]"
	>
		{#each visible as entry (projectEntryKey(entry))}
			{@const key = projectEntryKey(entry)}
			{@const items = menuItems(entry)}
			<li>
				<ContextMenu.Root>
					<ContextMenu.Trigger>
						<div
							class="group flex min-h-16 items-center gap-3 py-2 ps-1 pe-1 hover:bg-[var(--video-editor-control-hover)] [@media(pointer:coarse)]:min-h-18"
						>
							{#if renamingKey === key}
								<span class="poster" aria-hidden="true">
									<span style={posterStyle(entry)}>
										{#if entry.thumbnailUrl}<img
												src={entry.thumbnailUrl}
												alt=""
												draggable="false"
											/>{/if}
									</span>
								</span>
								<Input
									bind:ref={renameInput}
									bind:value={renameDraft}
									aria-label={m.video_editor_project_name()}
									maxlength={100}
									dir="auto"
									class="max-w-md"
									onkeydown={(event) => {
										if (event.key === 'Enter') {
											event.preventDefault();
											void commitRename(entry);
										} else if (event.key === 'Escape') {
											event.preventDefault();
											renamingKey = null;
										}
									}}
									onblur={() => void commitRename(entry)}
								/>
							{:else}
								<button
									type="button"
									class="flex min-w-0 flex-1 items-center gap-3 rounded-md text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)]"
									onclick={() => actions.open(entry)}
								>
									<span class="poster" aria-hidden="true">
										<span style={posterStyle(entry)}>
											{#if entry.thumbnailUrl}<img
													src={entry.thumbnailUrl}
													alt=""
													draggable="false"
												/>{/if}
										</span>
									</span>
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm font-medium"><bdi>{entry.name}</bdi></span>
										<span
											class="block truncate text-xs text-[var(--video-editor-muted)] tabular-nums"
											>{metadata(entry)}</span
										>
									</span>
								</button>
							{/if}
							<span
								class="hidden shrink-0 items-center gap-1 text-xs text-[var(--video-editor-muted)] sm:inline-flex"
							>
								{#if entry.syncStatus === 'needs_attention'}
									<ProtectedIcon icon="warning" class="size-3.5 text-destructive" />
								{:else if entry.storage === 'local'}
									<ThemeIcon role="devices" class="size-3.5" />
								{:else}
									<ProtectedIcon icon="cloud" class="size-3.5" />
								{/if}
								{badge(entry)}
							</span>
							<DropdownMenu.Root>
								<DropdownMenu.Trigger>
									{#snippet child({ props })}
										<Tip label={m.common_more_actions()}>
											{#snippet trigger(tipProps)}
												<Button
													{...mergeProps(props, tipProps)}
													variant="ghost"
													size="icon-sm"
													class="shrink-0"
													disabled={busyKey !== null}
													aria-busy={busyKey === key}
													aria-label={m.video_editor_project_actions({ name: entry.name })}
												>
													{#if busyKey === key}
														<ProtectedIcon
															icon="loading"
															class="size-4 animate-spin motion-reduce:animate-none"
														/>
													{:else}
														<ThemeIcon role="more-horizontal" class="size-4" />
													{/if}
												</Button>
											{/snippet}
										</Tip>
									{/snippet}
								</DropdownMenu.Trigger>
								<DropdownMenu.Content class="video-editor-theme w-56" align="end">
									{#each items as item (item.id)}
										{#if item.destructive}<DropdownMenu.Separator />{/if}
										<DropdownMenu.Item
											variant={item.destructive ? 'destructive' : 'default'}
											onclick={item.run}
										>
											<ThemeIcon role={item.icon} class="size-4" />
											{item.label}
										</DropdownMenu.Item>
									{/each}
								</DropdownMenu.Content>
							</DropdownMenu.Root>
						</div>
					</ContextMenu.Trigger>
					<ContextMenu.Content class="video-editor-theme w-56">
						{#each items as item (item.id)}
							{#if item.destructive}<ContextMenu.Separator />{/if}
							<ContextMenu.Item
								variant={item.destructive ? 'destructive' : 'default'}
								disabled={busyKey !== null}
								onclick={item.run}
							>
								<ThemeIcon role={item.icon} class="size-4" />
								{item.label}
							</ContextMenu.Item>
						{/each}
					</ContextMenu.Content>
				</ContextMenu.Root>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.poster {
		display: flex;
		width: 4rem;
		height: 2.5rem;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
	}
	.poster > span {
		display: block;
		overflow: hidden;
		border-radius: 4px;
		background: var(--video-editor-control);
		box-shadow: inset 0 0 0 1px var(--video-editor-border);
	}
	.poster img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
