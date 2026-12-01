<script lang="ts">
	import { exportFolderName } from '../workspace-fs/export-storage';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		deleteExportEntry,
		listExportEntries,
		readExportFile,
		type ExportEntry
	} from '../workspace-fs/exports';
	import { createLogger } from '@openpost/editor-shared/workspace';
	import { formatBytes as formatByteSize } from '#lib/byte-size.ts';

	const logger = createLogger('SavedExports');

	interface Props {
		projectId: string;
		refreshKey?: string;
		listFiles?: typeof listExportEntries;
		readFile?: typeof readExportFile;
		deleteEntry?: typeof deleteExportEntry;
		getFolderName?: typeof exportFolderName;
		/** Path of the export being uploaded for a post. */
		postingPath?: string;
		onopen?: (savedPath: string) => void;
		onpost?: (savedPath: string, name: string) => void;
	}
	type LoadTrigger = Pick<Props, 'projectId' | 'refreshKey'>;

	let {
		projectId,
		refreshKey = '',
		listFiles = listExportEntries,
		readFile = readExportFile,
		deleteEntry = deleteExportEntry,
		getFolderName = exportFolderName,
		postingPath = '',
		onopen,
		onpost
	}: Props = $props();

	let entries = $state<ExportEntry[] | null>(null);
	let loading = $state(false);
	let loadError = $state('');
	let operationError = $state('');
	let busyPath = $state('');
	let deleteDialogOpen = $state(false);
	let pendingDelete = $state<ExportEntry | null>(null);
	let loadGeneration = 0;

	const folderName = $derived(getFolderName(projectId));

	function pathKey(entry: ExportEntry): string {
		return entry.path.join('/');
	}

	function isArchive(name: string): boolean {
		return /\.zip$/i.test(name);
	}

	function isAudioFile(name: string): boolean {
		return /\.(aac|m4a|mp3|opus|wav)$/i.test(name);
	}

	function formatBytes(bytes: number): string {
		return formatByteSize(bytes, { base: 'iec' }) ?? '—';
	}

	function formatDate(timestamp: number): string {
		if (timestamp <= 0) return '';
		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(timestamp);
	}

	async function load(trigger: LoadTrigger = { projectId, refreshKey }): Promise<void> {
		const generation = ++loadGeneration;
		loading = true;
		loadError = '';
		try {
			const next = await listFiles(trigger.projectId);
			if (generation === loadGeneration) entries = next;
		} catch (cause) {
			if (generation === loadGeneration) {
				entries = null;
				loadError = m.video_editor_saved_exports_load_failed();
				logger.error('Failed to list saved exports', cause);
			}
		} finally {
			if (generation === loadGeneration) loading = false;
		}
	}

	async function download(entry: ExportEntry): Promise<void> {
		if (entry.kind !== 'file') return;
		const key = pathKey(entry);
		if (busyPath) return;
		busyPath = key;
		operationError = '';
		let url = '';
		try {
			const blob = await readFile(entry.path);
			if (!blob) {
				await load();
				operationError = m.video_editor_saved_exports_missing();
				return;
			}
			url = URL.createObjectURL(blob);
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = entry.name;
			document.body.appendChild(anchor);
			anchor.click();
			anchor.remove();
		} catch (cause) {
			logger.error('Failed to download saved export', cause);
			operationError = m.video_editor_saved_exports_download_failed();
		} finally {
			if (url) window.setTimeout(() => URL.revokeObjectURL(url), 0);
			busyPath = '';
		}
	}

	function requestDelete(entry: ExportEntry): void {
		operationError = '';
		pendingDelete = entry;
		deleteDialogOpen = true;
	}

	async function confirmDelete() {
		if (!pendingDelete) return { ok: false, message: m.video_editor_saved_exports_delete_failed() };
		const entry = pendingDelete;
		busyPath = pathKey(entry);
		try {
			await deleteEntry(entry.path, entry.kind === 'directory');
			await load();
			pendingDelete = null;
			return {
				ok: true,
				successMessage: m.video_editor_saved_exports_deleted({ name: entry.name })
			};
		} catch (cause) {
			logger.error('Failed to delete saved export', cause);
			return { ok: false, message: m.video_editor_saved_exports_delete_failed() };
		} finally {
			busyPath = '';
		}
	}

	$effect(() => {
		void load({ projectId, refreshKey });
	});
</script>

<div class="space-y-2" data-testid="saved-exports-panel">
	{#if loadError}
		<InlineNotice tone="error" size="compact" message={loadError}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => void load()}>
					{m.video_editor_saved_exports_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if operationError}
		<InlineNotice
			tone="error"
			size="compact"
			message={operationError}
			onDismiss={() => (operationError = '')}
			dismissLabel={m.common_dismiss()}
		/>
	{/if}

	{#if loading && entries === null}
		<div
			class="flex items-center gap-2 py-3 text-xs text-[var(--video-editor-muted)]"
			role="status"
		>
			<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
			{m.common_loading()}
		</div>
	{:else if entries?.length === 0}
		<p class="py-2 text-xs text-[var(--video-editor-muted)]">
			{m.video_editor_saved_exports_empty()}
		</p>
	{:else if entries}
		<ul class="-mx-1">
			{#each entries as entry (pathKey(entry))}
				<li>
					<ContextMenu.Root>
						<ContextMenu.Trigger>
							<div
								data-export-path={pathKey(entry)}
								class="flex items-center gap-2 rounded-md px-1 py-1.5 hover:bg-[var(--video-editor-control-hover)]"
							>
								{#if entry.kind === 'directory'}
									<ThemeIcon
										role="folder"
										class="size-4 shrink-0 text-[var(--video-editor-muted)]"
									/>
								{:else if isAudioFile(entry.name)}
									<ProtectedIcon
										icon="media-audio"
										class="size-4 shrink-0 text-[var(--video-editor-muted)]"
									/>
								{:else}
									<ProtectedIcon
										icon="media-video"
										class="size-4 shrink-0 text-[var(--video-editor-muted)]"
									/>
								{/if}
								<div class="min-w-0 flex-1">
									<Tip label={entry.name}>
										{#snippet trigger(props)}
											<p {...props} class="truncate text-sm leading-tight">{entry.name}</p>
										{/snippet}
									</Tip>
									<p class="text-xs text-[var(--video-editor-muted)] tabular-nums">
										{entry.kind === 'directory'
											? m.video_editor_saved_exports_folder()
											: formatBytes(entry.size)}{#if entry.lastModified > 0}
											· {formatDate(entry.lastModified)}{/if}
									</p>
								</div>
								{#if entry.kind === 'file'}
									<div class="flex shrink-0 gap-0.5">
										{#if onpost && !isArchive(entry.name)}
											<Tip label={m.video_editor_use_in_post()}>
												{#snippet trigger(props)}
													<Button
														{...props}
														variant="ghost"
														size="icon-xs"
														disabled={Boolean(postingPath)}
														onclick={() => onpost(pathKey(entry), entry.name)}
														aria-label={m.video_editor_use_in_post()}
													>
														{#if postingPath === pathKey(entry)}
															<ProtectedIcon
																icon="loading"
																class="animate-spin motion-reduce:animate-none"
															/>
														{:else}
															<ThemeIcon role="send" />
														{/if}
													</Button>
												{/snippet}
											</Tip>
										{/if}
										{#if onopen && !isArchive(entry.name)}
											<Tip label={m.video_editor_export_open()}>
												{#snippet trigger(props)}
													<Button
														{...props}
														variant="ghost"
														size="icon-xs"
														onclick={() => onopen(pathKey(entry))}
														aria-label={m.video_editor_export_open()}
													>
														<ThemeIcon role="external-link" />
													</Button>
												{/snippet}
											</Tip>
										{/if}
										<Tip label={m.video_editor_export_download()}>
											{#snippet trigger(props)}
												<Button
													{...props}
													variant="ghost"
													size="icon-xs"
													disabled={Boolean(busyPath)}
													onclick={() => void download(entry)}
													aria-label={m.video_editor_saved_exports_download_named({
														name: entry.name
													})}
												>
													{#if busyPath === pathKey(entry)}
														<ProtectedIcon
															icon="loading"
															class="animate-spin motion-reduce:animate-none"
														/>
													{:else}
														<ThemeIcon role="download" />
													{/if}
												</Button>
											{/snippet}
										</Tip>
									</div>
								{/if}
							</div>
						</ContextMenu.Trigger>
						<ContextMenu.Content class="video-editor-theme w-64">
							{#if entry.kind === 'file'}
								<ContextMenu.Item disabled={Boolean(busyPath)} onclick={() => void download(entry)}>
									{m.video_editor_export_download()}
								</ContextMenu.Item>
								{#if onopen && !isArchive(entry.name)}
									<ContextMenu.Item onclick={() => onopen(pathKey(entry))}>
										{m.video_editor_export_open()}
									</ContextMenu.Item>
								{/if}
								{#if onpost && !isArchive(entry.name)}
									<ContextMenu.Item
										disabled={Boolean(postingPath)}
										onclick={() => onpost(pathKey(entry), entry.name)}
									>
										{m.video_editor_use_in_post()}
									</ContextMenu.Item>
								{/if}
								<ContextMenu.Separator />
							{/if}
							<ContextMenu.Item
								variant="destructive"
								disabled={Boolean(busyPath)}
								onclick={() => requestDelete(entry)}
							>
								{m.video_editor_saved_exports_delete_named({ name: entry.name })}
							</ContextMenu.Item>
						</ContextMenu.Content>
					</ContextMenu.Root>
				</li>
			{/each}
		</ul>
	{/if}
	{#if folderName}
		<p class="flex items-center gap-1.5 text-xs text-[var(--video-editor-muted)]">
			<ThemeIcon role="folder" class="size-3.5 shrink-0" />
			<span class="truncate">{m.video_editor_saved_exports_location({ folder: folderName })}</span>
		</p>
	{/if}
</div>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={pendingDelete
		? m.video_editor_saved_exports_delete_title({ name: pendingDelete.name })
		: ''}
	description={m.video_editor_saved_exports_delete_description()}
	onConfirm={confirmDelete}
/>
