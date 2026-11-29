<script lang="ts">
	import { isAbortError, toUserMessage } from '$lib/errors';
	import { appBranding } from '$lib/app-branding.svelte';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '$lib/app-path';
	import EditorStart from '$lib/components/editor-start.svelte';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import PageLoading from '$lib/components/page-loading.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { m } from '$lib/paraglide/messages';
	import { getLocaleTag } from '$lib/i18n';
	import { showToast } from '$lib/toast';
	import { ThemeIcon } from '$lib/themes/icons';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import type { BundleProgress } from '@openpost/editor-shared/project-bundle';
	import { onPermissionLost } from '@openpost/editor-shared/workspace';
	import { onDestroy, onMount, untrack } from 'svelte';
	import NewVideoDialog from '$lib/video-editor/components/new-video-dialog.svelte';
	import ProjectList, {
		type ProjectListActions
	} from '$lib/video-editor/components/project-list.svelte';
	import ProjectTrashDialog, {
		type TrashedProject
	} from '$lib/video-editor/components/project-trash-dialog.svelte';
	import type { ProjectSettingsTarget } from '$lib/video-editor/components/project-settings-dialog.svelte';
	import WorkspaceGatePanel from '$lib/video-editor/components/workspace-gate-panel.svelte';
	import WorkspaceIndicator from '$lib/video-editor/components/workspace-indicator.svelte';
	import { createWorkspaceGate } from '$lib/video-editor/gate/workspace-gate.svelte';
	import { importProjectBundle } from '$lib/video-editor/project-bundle/bundle-import';
	import { importProjectSnapshotFile } from '$lib/video-editor/project-bundle/snapshot-service';
	import { importLocalProjectToCloud } from '$lib/video-editor/cloud/import-local-project';
	import { readCloudProjectPoster } from '$lib/video-editor/cloud/project-poster-cache';
	import type { CloudVideoProjectSummary } from '$lib/video-editor/cloud/project-repository';
	import {
		isCloudProjectAvailableOffline,
		keepCloudProjectAvailableOffline,
		removeCloudProjectOfflineCopy
	} from '$lib/video-editor/cloud/offline-project-cache';
	import { projectPresetName } from '$lib/video-editor/project/preset-label';
	import {
		cloudProjectRepository,
		createVideoProject,
		duplicateProject,
		exportProjectFile,
		rememberedNewVideoStorage,
		renameStoredProject,
		restoreStoredProject,
		trashStoredProject,
		type StoredProjectRef
	} from '$lib/video-editor/project/project-operations';
	import {
		formatShortDate,
		projectEntryKey,
		type ProjectListEntry,
		type ProjectStorage
	} from '$lib/video-editor/project/project-list';
	import {
		formatProjectAspectRatio,
		PROJECT_PRESETS,
		type ProjectCreationSettings
	} from '$lib/video-editor/project/project-presets';
	import { permanentlyDeleteProject } from '$lib/video-editor/project/project-trash';
	import { createWorkspaceProjectCatalog } from '$lib/video-editor/project/workspace-project-catalog.svelte';
	import { releaseLocalVideoProjectThumbnails } from '$lib/video-editor/project/workspace-project-catalog';
	import {
		DEFAULT_TRASH_TTL_MS,
		listTrashedProjects,
		sweepTrashOlderThan,
		type TrashedProjectEntry
	} from '$lib/video-editor/workspace-fs/trash';

	type OperationKind =
		| 'create'
		| 'duplicate'
		| 'export'
		| 'import'
		| 'offline'
		| 'move'
		| 'rename'
		| 'trash'
		| 'restore'
		| 'purge';

	interface CloudDetails {
		width: number;
		height: number;
		fps: number;
		duration: number;
		/** The summary revision these details were read from. */
		revision: string;
	}

	const gate = createWorkspaceGate();
	const projectCatalog = createWorkspaceProjectCatalog(gate);
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	/** The one running project operation; every other one waits for it. */
	let operation = $state<{ kind: OperationKind; key: string } | null>(null);
	let bundleProgress = $state<BundleProgress | null>(null);
	let bundleController = $state<AbortController | null>(null);

	let localTrash = $state.raw<TrashedProjectEntry[]>([]);
	let cloudProjects = $state.raw<CloudVideoProjectSummary[]>([]);
	let cloudTrash = $state.raw<CloudVideoProjectSummary[]>([]);
	let cloudOfflineIds = $state.raw<string[]>([]);
	let cloudDetails = $state.raw<Record<string, CloudDetails>>({});
	let cloudPosterUrls = $state.raw<Record<string, string>>({});
	let cloudLoading = $state(false);
	let cloudError = $state('');
	let cloudGeneration = 0;
	let trashGeneration = 0;

	let newVideoOpen = $state(false);
	let newVideoFormat = $state<ProjectCreationSettings | 'custom' | null>(null);
	let settingsOpen = $state(false);
	let settingsTarget = $state<ProjectSettingsTarget | null>(null);
	let trashOpen = $state(false);
	let importInput = $state<HTMLInputElement | null>(null);

	const entries = $derived<ProjectListEntry[]>([
		...projectCatalog.projects.map((project) => ({
			id: project.id,
			storage: 'local' as const,
			name: project.name,
			updatedAt: project.updatedAt,
			width: project.metadata.width,
			height: project.metadata.height,
			fps: project.metadata.fps,
			duration: project.duration,
			thumbnailUrl: projectCatalog.thumbnailUrls[project.id]
		})),
		...cloudProjects.map((project) => ({
			id: project.id,
			storage: 'cloud' as const,
			name: project.name,
			updatedAt: Date.parse(project.updatedAt) || 0,
			thumbnailUrl: cloudPosterUrls[project.id],
			offline: cloudOfflineIds.includes(project.id),
			syncStatus: project.syncStatus,
			...cloudDetails[project.id]
		}))
	]);
	const trashEntries = $derived<TrashedProject[]>(
		[
			...localTrash.map((entry) => ({
				id: entry.id,
				storage: 'local' as const,
				name: entry.marker.originalName,
				deletedAt: entry.marker.deletedAt
			})),
			...cloudTrash.map((project) => ({
				id: project.id,
				storage: 'cloud' as const,
				name: project.name,
				deletedAt: Date.parse(project.trashedAt) || 0
			}))
		].sort((left, right) => right.deletedAt - left.deletedAt)
	);
	const loading = $derived(
		entries.length === 0 &&
			(projectCatalog.loading || cloudLoading || (!workspaceId && gate.state === 'initializing'))
	);
	/** Local projects stay hidden until the folder is connected; say so when it matters. */
	const showGate = $derived(
		gate.state === 'reconnect' ||
			(!workspaceId && (gate.state === 'pick' || gate.state === 'unavailable'))
	);

	function ref(entry: Pick<ProjectListEntry, 'id' | 'storage'>): StoredProjectRef {
		return { projectId: entry.id, storage: entry.storage, workspaceId };
	}

	async function refresh(storage: ProjectStorage | 'all' = 'all'): Promise<void> {
		await Promise.all([
			storage !== 'cloud' ? Promise.all([projectCatalog.refresh(), loadLocalTrash()]) : null,
			storage !== 'local' ? loadCloudProjects() : null
		]);
	}

	async function loadCloudProjects(): Promise<void> {
		const generation = ++cloudGeneration;
		const id = workspaceId;
		if (!id) {
			cloudProjects = [];
			cloudTrash = [];
			releaseLocalVideoProjectThumbnails(cloudPosterUrls);
			cloudPosterUrls = {};
			return;
		}
		cloudLoading = true;
		cloudError = '';
		try {
			const projects = (await cloudProjectRepository(id).listSummaries(true)).filter(
				(project) => project.schemaFamily !== 'quick-cut'
			);
			if (generation !== cloudGeneration) return;
			cloudProjects = projects.filter((project) => !project.trashedAt);
			cloudTrash = projects.filter((project) => project.trashedAt);
			void loadCloudExtras(generation, id, cloudProjects);
		} catch (error) {
			if (generation === cloudGeneration) {
				cloudError = toUserMessage(error, m.video_editor_cloud_projects_load_failed());
			}
		} finally {
			if (generation === cloudGeneration) cloudLoading = false;
		}
	}

	/** Offline state and canvas details are enhancements; the list stays usable without them. */
	async function loadCloudExtras(
		generation: number,
		id: string,
		projects: CloudVideoProjectSummary[]
	): Promise<void> {
		const current = (): boolean => generation === cloudGeneration && id === workspaceId;
		void Promise.all(
			projects.map(async (project) =>
				(await isCloudProjectAvailableOffline(id, project.id).catch(() => false))
					? project.id
					: null
			)
		).then((ids) => {
			if (current()) cloudOfflineIds = ids.filter((value) => value !== null);
		});
		void loadCloudPosters(current, id, projects);
		const repository = cloudProjectRepository(id);
		const missing = projects.filter(
			(project) => cloudDetails[project.id]?.revision !== project.updatedAt
		);
		for (let index = 0; index < missing.length; index += 4) {
			const batch = await Promise.all(
				missing.slice(index, index + 4).map(async (project) => {
					try {
						const { document } = await repository.get(project.id);
						return [
							project.id,
							{
								width: document.metadata.width,
								height: document.metadata.height,
								fps: document.metadata.fps,
								duration: document.duration,
								revision: project.updatedAt
							}
						] as const;
					} catch {
						return null;
					}
				})
			);
			if (!current()) return;
			cloudDetails = {
				...cloudDetails,
				...Object.fromEntries(batch.filter((entry) => entry !== null))
			};
		}
	}

	/** Cloud posters are kept in this browser; projects never opened here show the placeholder. */
	async function loadCloudPosters(
		current: () => boolean,
		id: string,
		projects: CloudVideoProjectSummary[]
	): Promise<void> {
		const posters = await Promise.all(
			projects.map(
				async (project) => [project.id, await readCloudProjectPoster(id, project.id)] as const
			)
		);
		const next: Record<string, string> = {};
		for (const [projectId, poster] of posters) {
			if (poster) next[projectId] = URL.createObjectURL(poster);
		}
		if (!current()) {
			releaseLocalVideoProjectThumbnails(next);
			return;
		}
		releaseLocalVideoProjectThumbnails(cloudPosterUrls);
		cloudPosterUrls = next;
	}

	onDestroy(() => releaseLocalVideoProjectThumbnails(cloudPosterUrls));

	async function loadLocalTrash(sweepExpired = false): Promise<void> {
		if (gate.state !== 'ready') return;
		const generation = ++trashGeneration;
		try {
			if (sweepExpired) {
				await sweepTrashOlderThan(DEFAULT_TRASH_TTL_MS, async (id) => {
					await permanentlyDeleteProject(id);
				});
			}
			const next = await listTrashedProjects();
			if (generation === trashGeneration) localTrash = next;
		} catch {
			// Trash is secondary; the project list stays usable when its markers cannot be read.
			if (generation === trashGeneration) localTrash = [];
		}
	}

	$effect(() => {
		void workspaceId;
		untrack(() => void loadCloudProjects());
	});

	$effect(() => {
		const state = gate.state;
		void gate.workspaceRevision;
		if (state === 'ready') untrack(() => void loadLocalTrash(true));
		else {
			trashGeneration += 1;
			localTrash = [];
		}
	});

	onMount(() =>
		onPermissionLost(() => {
			showToast(m.video_editor_gate_permission_lost());
		})
	);

	/** Run one project operation at a time and report failures in the user's words. */
	async function run(
		kind: OperationKind,
		key: string,
		fallback: string,
		work: () => Promise<void>
	): Promise<void> {
		if (operation) return;
		operation = { kind, key };
		try {
			await work();
		} catch (error) {
			if (!isAbortError(error)) showToast(toUserMessage(error, fallback), 'error');
		} finally {
			operation = null;
		}
	}

	function openNewVideo(format: ProjectCreationSettings | 'custom' | null): void {
		newVideoFormat = format;
		newVideoOpen = true;
	}

	/**
	 * A format tile is the whole choice: it creates a project with the default
	 * name where new videos usually go. New video stays for naming or storage
	 * choices, and opens instead when a local folder still needs connecting.
	 */
	async function createWithFormat(format: (typeof PROJECT_PRESETS)[number]): Promise<void> {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		const storage = workspaceId ? rememberedNewVideoStorage() : 'local';
		if (storage === 'local' && gate.state !== 'ready') {
			openNewVideo(format);
			return;
		}
		const failed =
			storage === 'cloud' ? m.video_editor_cloud_create_failed() : m.video_editor_create_failed();
		await run('create', format.id, failed, async () => {
			const projectId = await createVideoProject({
				name: m.video_editor_new_video_default_name({
					date: formatShortDate(new Date(), getLocaleTag())
				}),
				settings: { width: format.width, height: format.height, fps: format.fps },
				storage,
				workspaceId
			});
			await goto(
				resolveAppPath(
					storage === 'cloud'
						? `/video-editor/${projectId}?storage=cloud`
						: `/video-editor/${projectId}`
				)
			);
		});
	}

	function openProject(entry: Pick<ProjectListEntry, 'id' | 'storage'>): void {
		void goto(
			resolveAppPath(
				entry.storage === 'cloud'
					? `/video-editor/${entry.id}?storage=cloud`
					: `/video-editor/${entry.id}`
			)
		);
	}

	async function restore(entry: Pick<ProjectListEntry, 'id' | 'storage' | 'name'>): Promise<void> {
		await run(
			'restore',
			projectEntryKey(entry),
			m.video_editor_project_restore_failed(),
			async () => {
				await restoreStoredProject(ref(entry));
				await refresh(entry.storage);
				showToast(m.video_editor_project_restored({ name: entry.name }), 'success');
			}
		);
	}

	async function withBundleProgress(
		initial: BundleProgress,
		work: (onProgress: (progress: BundleProgress) => void, signal: AbortSignal) => Promise<void>
	): Promise<void> {
		const controller = new AbortController();
		bundleController = controller;
		bundleProgress = initial;
		try {
			await work((progress) => (bundleProgress = progress), controller.signal);
		} catch (error) {
			if (isAbortError(error) && controller.signal.aborted) {
				showToast(m.video_editor_project_bundle_canceled());
				return;
			}
			throw error;
		} finally {
			if (bundleController === controller) {
				bundleController = null;
				bundleProgress = null;
			}
		}
	}

	const listActions: ProjectListActions = {
		open: openProject,
		rename: (entry, name) =>
			run('rename', projectEntryKey(entry), m.video_editor_project_update_failed(), async () => {
				await renameStoredProject(ref(entry), name);
				await refresh(entry.storage);
			}),
		settings: (entry) => {
			settingsTarget = { kind: 'stored', ...ref(entry) };
			settingsOpen = true;
		},
		duplicate: (entry) =>
			void run(
				'duplicate',
				projectEntryKey(entry),
				m.video_editor_project_duplicate_failed(),
				async () => {
					const copy = await duplicateProject(ref(entry));
					await refresh(entry.storage);
					showToast(m.video_editor_project_duplicated({ name: copy.name }), 'success');
				}
			),
		toggleOffline: (entry) =>
			void run('offline', projectEntryKey(entry), m.video_editor_offline_failed(), async () => {
				if (entry.offline) {
					await removeCloudProjectOfflineCopy(workspaceId, entry.id);
					cloudOfflineIds = cloudOfflineIds.filter((id) => id !== entry.id);
				} else {
					await keepCloudProjectAvailableOffline(cloudProjectRepository(workspaceId), entry.id);
					cloudOfflineIds = [...cloudOfflineIds, entry.id];
				}
			}),
		exportFile: (entry) =>
			void run('export', projectEntryKey(entry), m.video_editor_project_export_failed(), () =>
				withBundleProgress({ stage: 'collecting', percent: 0 }, async (onProgress, signal) => {
					await exportProjectFile({ ...ref(entry), name: entry.name, onProgress, signal });
					showToast(m.video_editor_project_bundle_exported({ name: entry.name }), 'success');
				})
			),
		moveToCloud: (entry) =>
			void run('move', projectEntryKey(entry), m.video_editor_cloud_import_failed(), async () => {
				const project = projectCatalog.projects.find((candidate) => candidate.id === entry.id);
				if (!project || !workspaceId) return;
				const moved = await importLocalProjectToCloud(project, cloudProjectRepository(workspaceId));
				openProject({ id: moved.id, storage: 'cloud' });
			}),
		trash: (entry) =>
			void run('trash', projectEntryKey(entry), m.video_editor_project_trash_failed(), async () => {
				await trashStoredProject(ref(entry));
				await refresh(entry.storage);
				showToast(m.video_editor_project_moved_to_trash(), 'success', {
					actionLabel: m.video_editor_undo(),
					onAction: () => void restore(entry)
				});
			})
	};

	async function purge(entry: TrashedProject): Promise<void> {
		await run('purge', projectEntryKey(entry), m.video_editor_project_trash_failed(), async () => {
			const result = await permanentlyDeleteProject(entry.id);
			await refresh('local');
			showToast(
				result.failedMediaIds.length > 0
					? m.video_editor_project_media_cleanup_partial({ count: result.failedMediaIds.length })
					: m.video_editor_project_deleted_forever({ name: entry.name }),
				result.failedMediaIds.length > 0 ? 'warning' : 'success'
			);
		});
	}

	async function emptyLocalTrash(): Promise<void> {
		await run('purge', 'trash', m.video_editor_project_trash_failed(), async () => {
			const targets = localTrash;
			const failed: string[] = [];
			let mediaFailures = 0;
			for (const entry of targets) {
				try {
					mediaFailures += (await permanentlyDeleteProject(entry.id)).failedMediaIds.length;
				} catch {
					failed.push(entry.marker.originalName);
				}
			}
			await refresh('local');
			if (failed.length > 0) {
				showToast(
					m.video_editor_project_trash_partial({
						deleted: targets.length - failed.length,
						names: failed.join(', ')
					}),
					'warning'
				);
			} else if (mediaFailures > 0) {
				showToast(
					m.video_editor_project_media_cleanup_partial({ count: mediaFailures }),
					'warning'
				);
			} else {
				showToast(m.video_editor_project_trash_emptied({ count: targets.length }), 'success');
			}
		});
	}

	async function importFile(event: Event & { currentTarget: HTMLInputElement }): Promise<void> {
		const input = event.currentTarget;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		await run('import', 'import', m.video_editor_project_import_failed(), async () => {
			if (/\.zip$/iu.test(file.name)) {
				await withBundleProgress(
					{ stage: 'validating', percent: 0 },
					async (onProgress, signal) => {
						const result = await importProjectBundle(file, { signal }, onProgress);
						await refresh('local');
						showToast(
							m.video_editor_project_bundle_imported({
								name: result.projectName,
								imported: result.mediaImported,
								reused: result.mediaReused
							}),
							'success'
						);
					}
				);
				return;
			}
			const result = await importProjectSnapshotFile(file);
			await refresh('local');
			showToast(
				result.unmatchedMedia.length > 0
					? m.video_editor_project_imported_missing_media({
							name: result.project.name,
							count: result.unmatchedMedia.length
						})
					: m.video_editor_project_imported({ name: result.project.name }),
				result.unmatchedMedia.length > 0 ? 'warning' : 'success'
			);
		});
	}

	function formatFrameStyle(width: number, height: number): string {
		const scale = Math.min(3 / width, 2 / height);
		return `width: ${width * scale}rem; height: ${height * scale}rem;`;
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.video_editor_title())}</title>
	<meta
		name="description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<link rel="canonical" href="https://app.openpo.st/video-editor" />
	<meta property="og:site_name" content="OpenPost" />
	<meta property="og:type" content="website" />
	<meta property="og:title" content="Free social media video editor - OpenPost Video Editor" />
	<meta
		property="og:description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<meta property="og:url" content="https://app.openpo.st/video-editor" />
	<meta property="og:image" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta property="og:image:secure_url" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta property="og:image:type" content="image/png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:image:alt" content="Video Editor OpenPost editor social preview." />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Free social media video editor - OpenPost Video Editor" />
	<meta
		name="twitter:description"
		content="Record or import footage, edit for four social formats, and export without a watermark."
	/>
	<meta name="twitter:image" content="https://app.openpo.st/og/app-video-editor.png" />
	<meta name="twitter:image:alt" content="Video Editor OpenPost editor social preview." />
</svelte:head>

<div
	class="video-editor-theme flex min-h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
>
	<EditorStart title={m.editor_start_video_title()} description="">
		{#snippet utility()}
			{#if gate.state === 'ready'}<WorkspaceIndicator {gate} />{/if}
		{/snippet}
		{#snippet actions()}
			<Input
				bind:ref={importInput}
				type="file"
				accept="application/json,.json,.openpost.json,application/zip,.zip,.openpost.zip"
				class="sr-only"
				tabindex={-1}
				aria-hidden="true"
				onchange={(event) => void importFile(event)}
			/>
			<Button
				variant="outline"
				class="max-sm:size-9 max-sm:px-0"
				disabled={gate.state !== 'ready' || operation !== null}
				aria-label={m.video_editor_project_import()}
				title={gate.state !== 'ready'
					? m.video_editor_project_bundle_folder_required()
					: m.video_editor_project_import()}
				onclick={() => importInput?.click()}
			>
				<ThemeIcon role="upload" class="size-4" />
				<span class="max-sm:hidden">{m.video_editor_project_import()}</span>
			</Button>
			<Button href="/video-editor/new?preset=quick-trim" variant="outline">
				{m.video_editor_quick_trim_title()}
			</Button>
			<Button onclick={() => openNewVideo(null)}>
				<ThemeIcon role="add" class="size-4" />
				{m.video_editor_new_video()}
			</Button>
		{/snippet}

		<section aria-label={m.video_editor_format()} class="mb-8">
			<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
				{#each PROJECT_PRESETS as preset (preset.id)}
					<button
						type="button"
						class="format-tile"
						disabled={operation !== null}
						onclick={() => void createWithFormat(preset)}
					>
						<span class="format-tile-frame" aria-hidden="true">
							<span style={formatFrameStyle(preset.width, preset.height)}></span>
						</span>
						<span class="text-sm font-medium">{projectPresetName(preset.id)}</span>
						<span class="text-xs text-[var(--video-editor-muted)] tabular-nums"
							>{formatProjectAspectRatio(preset.width, preset.height)}</span
						>
					</button>
				{/each}
				<button type="button" class="format-tile" onclick={() => openNewVideo('custom')}>
					<span class="format-tile-frame" aria-hidden="true">
						<span class="grid place-items-center border-dashed" style={formatFrameStyle(4, 3)}>
							<ThemeIcon role="add" class="size-4" />
						</span>
					</span>
					<span class="text-sm font-medium">{m.video_editor_project_preset_custom()}</span>
				</button>
			</div>
		</section>

		{#if bundleProgress}
			<div class="mb-4 flex items-center gap-3" role="status" aria-live="polite">
				<span class="text-sm">
					{operation?.kind === 'import'
						? m.video_editor_project_bundle_importing()
						: m.video_editor_project_bundle_exporting()}
				</span>
				<div
					class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--video-editor-control)]"
					role="progressbar"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={Math.round(bundleProgress.percent)}
					aria-label={operation?.kind === 'import'
						? m.video_editor_project_bundle_importing()
						: m.video_editor_project_bundle_exporting()}
				>
					<div
						class="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
						style:width={`${Math.max(0, Math.min(100, bundleProgress.percent))}%`}
					></div>
				</div>
				<span class="text-sm tabular-nums">{Math.round(bundleProgress.percent)}%</span>
				<Button
					variant="ghost"
					size="sm"
					disabled={!bundleController || bundleController.signal.aborted}
					onclick={() => bundleController?.abort()}
				>
					{m.video_editor_project_bundle_cancel()}
				</Button>
			</div>
		{/if}

		<section aria-label={m.video_editor_projects_title()}>
			{#if cloudError}
				<InlineNotice tone="error" class="mb-4">
					{cloudError}
					<Button class="ms-2" variant="outline" size="sm" onclick={() => void loadCloudProjects()}
						>{m.common_retry()}</Button
					>
				</InlineNotice>
			{/if}
			{#if projectCatalog.error}
				<InlineNotice tone="error" class="mb-4"
					>{m.video_editor_local_projects_load_failed()}</InlineNotice
				>
			{/if}
			{#if loading}
				<PageLoading label={m.editors_loading()} />
			{:else if entries.length === 0}
				<p class="py-10 text-center text-sm text-[var(--video-editor-muted)]">
					{m.video_editor_projects_none()}
				</p>
			{:else}
				<ProjectList
					{entries}
					busyKey={operation ? operation.key : null}
					actions={workspaceId ? listActions : { ...listActions, moveToCloud: undefined }}
				/>
			{/if}

			{#if showGate}
				<div class="mt-6"><WorkspaceGatePanel {gate} variant="inline" /></div>
			{/if}

			{#if trashEntries.length > 0}
				<button
					type="button"
					class="mt-4 inline-flex min-h-8 items-center gap-1.5 rounded-md text-sm text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
					onclick={() => (trashOpen = true)}
				>
					<ThemeIcon role="delete" class="size-4" />
					{m.video_editor_project_trash_count({ count: trashEntries.length })}
				</button>
			{/if}
		</section>
	</EditorStart>
</div>

<NewVideoDialog bind:open={newVideoOpen} initialFormat={newVideoFormat} {gate} />

{#if settingsTarget}
	{#await import('$lib/video-editor/components/project-settings-dialog.svelte') then { default: ProjectSettingsDialog }}
		<ProjectSettingsDialog
			bind:open={settingsOpen}
			target={settingsTarget}
			onsaved={async () => {
				if (settingsTarget?.kind === 'stored') await refresh(settingsTarget.storage);
				showToast(m.video_editor_project_changes_saved(), 'success');
			}}
		/>
	{/await}
{/if}

<ProjectTrashDialog
	bind:open={trashOpen}
	entries={trashEntries}
	busyKey={operation ? operation.key : null}
	onrestore={restore}
	onpurge={purge}
	onemptytrash={emptyLocalTrash}
/>

<style>
	.format-tile {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.125rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.75rem;
		background: var(--video-editor-panel);
		padding: 0.75rem;
		text-align: start;
		transition: border-color 160ms ease-out;
	}
	.format-tile:hover {
		border-color: var(--video-editor-focus);
	}
	.format-tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.format-tile-frame {
		display: flex;
		height: 2.5rem;
		width: 3rem;
		align-items: center;
		justify-content: center;
		margin-block-end: 0.5rem;
	}
	.format-tile-frame > span {
		border: 1.5px solid currentColor;
		border-radius: 3px;
		opacity: 0.6;
	}
	@media (prefers-reduced-motion: reduce) {
		.format-tile {
			transition: none;
		}
	}
</style>
