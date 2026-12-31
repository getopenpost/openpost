/*
 * Media import orchestration for the open editor project: the file picker,
 * Cloud project assets, a Composer video handed over in the URL and the
 * unsupported-audio decision.
 */
import { goto } from '$app/navigation';
import type { ReadonlyURL } from '$app/state';
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import { CloudVideoProjectRepository } from '../cloud/project-repository';
import {
	importCloudProjectAssetFile,
	importCloudProjectAssets
} from '../cloud/import-project-assets';
import { editorCommands } from '../commands/registry';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { importCopiedFile } from '../media/import.svelte';
import { associateMediaBatchWithProject } from '../workspace-fs/project-media';
import { pickMediaFiles, pickMediaFolder } from '../media/pick-files';
import { mediaPool } from '../media/pool.svelte';
import type { ProjectMediaDeleteResult } from '../media/project-media-delete';
import { loadWorkspaceMediaFile } from '../media/workspace-source';
import type { Project } from '../project/types';
import { insertMediaAtFrame, insertMediaInOrder } from '../timeline/actions/insert-media';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { EditorDialogs } from './editor-dialogs.svelte';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage, UserFacingError } from '#lib/errors.ts';
import { showToast } from '#lib/toast.ts';
import { captionFileFormat } from '../transcript/srt';
import {
	CAPTION_FILE_EXTENSIONS,
	captionFileFrameForClip,
	importCaptionFile
} from '../transcript/caption-files';

export interface MediaImportEnvironment {
	readonly projectId: string;
	readonly cloudStorage: boolean;
	readonly workspaceId: string | undefined;
	readonly url: ReadonlyURL;
}

export class MediaImportController {
	sourceImportBusy = $state(false);
	sourceImportError = $state('');
	#sourceImportKey = '';
	readonly env: MediaImportEnvironment;
	readonly dialogs: EditorDialogs;
	/** Shows the Media panel, where imported clips and import failures appear. */
	readonly showMediaPanel: () => void;

	constructor(env: MediaImportEnvironment, dialogs: EditorDialogs, showMediaPanel: () => void) {
		this.env = env;
		this.dialogs = dialogs;
		this.showMediaPanel = showMediaPanel;
	}

	#repository(workspaceId: string) {
		return new CloudVideoProjectRepository<Project>(workspaceId);
	}

	/** Imports into Cloud project storage; undefined for local projects. */
	get projectAssetImporter(): ProjectAssetImporter | undefined {
		return this.env.cloudStorage ? this.importCloudProjectAsset : undefined;
	}

	importCloudProjectAsset: ProjectAssetImporter = async (file, options) => {
		const workspaceId = this.env.workspaceId;
		if (!workspaceId) {
			throw new Error('Open this Cloud project from a Workspace, then try adding the asset again.');
		}
		try {
			return await importCloudProjectAssetFile({
				projectId: options.projectId,
				repository: this.#repository(workspaceId),
				file,
				tags: options.tags,
				attribution: options.attribution,
				duration: options.duration,
				width: options.width,
				height: options.height,
				capture: options.capture,
				onUnsupportedAudio: options.onUnsupportedAudio
			});
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Workspace root is not set')) {
				throw new UserFacingError(m.video_editor_cloud_asset_save_failed(), { cause: error });
			}
			throw error;
		}
	};

	deleteCloudProjectMedia = async (
		targetProjectId: string,
		stableMediaId: string
	): Promise<ProjectMediaDeleteResult> => {
		const workspaceId = this.env.workspaceId;
		if (!workspaceId) throw new Error('Open this Cloud project from a Workspace, then try again.');
		await this.#repository(workspaceId).deleteAssetForMedia(targetProjectId, stableMediaId);
		return { deletedWorkspaceBytes: true, remainingProjectIds: [] };
	};

	renameCloudProjectMedia = async (stableMediaId: string, fileName: string): Promise<void> => {
		const workspaceId = this.env.workspaceId;
		const projectId = this.env.projectId;
		if (!workspaceId || !projectId)
			throw new Error('Open this Cloud project from a Workspace, then try again.');
		await this.#repository(workspaceId).renameMedia(projectId, stableMediaId, fileName);
	};

	/** Opens the file picker and imports into the project's storage. Returns imported ids. */
	async importFromPicker(options: { place?: boolean } = {}): Promise<string[]> {
		if (!this.env.projectId) return [];
		return this.importFiles(await pickMediaFiles(), options);
	}

	/** Opens the folder picker and imports every supported media file inside it. */
	async importFromFolderPicker(options: { place?: boolean } = {}): Promise<string[]> {
		if (!this.env.projectId) return [];
		const picked = await pickMediaFolder();
		if (!picked) return [];
		if (picked.files.length === 0) {
			showToast(m.video_editor_folder_empty({ path: picked.name }), 'info');
			return [];
		}
		return this.importFiles(picked.files, options);
	}

	/**
	 * Imports files into the project's storage, one card each in Media. With `place`, each clip also
	 * joins the timeline as soon as it is ready, in the order given.
	 */
	async importFiles(files: readonly File[], options: { place?: boolean } = {}): Promise<string[]> {
		const projectId = this.env.projectId;
		if (!projectId || files.length === 0) return [];
		const isCurrent = () =>
			this.env.projectId === projectId && editorSession.project?.id === projectId;
		const onImported = (media: MediaMetadata) => {
			if (options.place && isCurrent()) this.placeInOrder([media]);
		};
		const media = files.filter((file) => !captionFileFormat(file.name));
		// Cards show the progress and any failure, so they come into view first.
		if (media.length > 0 && !options.place) this.showMediaPanel();
		const imported: string[] = [];
		const workspaceId = this.env.workspaceId ?? '';
		if (this.env.cloudStorage && workspaceId) {
			imported.push(
				...(await importCloudProjectAssets(media, {
					projectId,
					isCurrent,
					repository: this.#repository(workspaceId),
					onUnsupportedAudio: this.dialogs.requestUnsupportedAudioDecision,
					onImported
				}))
			);
		} else {
			const LOCAL_IMPORT_CONCURRENCY = 4;
			const results: Array<{ done: boolean; id?: string; media?: MediaMetadata }> = Array.from(
				{ length: media.length },
				() => ({ done: false })
			);
			let nextToPlace = 0;
			const flushOrderedPlacements = () => {
				while (nextToPlace < results.length && results[nextToPlace]!.done) {
					const finished = results[nextToPlace]!;
					nextToPlace += 1;
					if (finished.id) imported.push(finished.id);
					if (finished.media) onImported(finished.media);
				}
			};
			let cursor = 0;
			const workerCount = Math.min(LOCAL_IMPORT_CONCURRENCY, media.length);
			await Promise.all(
				Array.from({ length: workerCount }, async () => {
					while (cursor < media.length) {
						const index = cursor++;
						const file = media[index]!;
						try {
							const id = await importCopiedFile(file, {
								projectId,
								deferProjectAssociation: true,
								onUnsupportedAudio: this.dialogs.requestUnsupportedAudioDecision
							});
							results[index] = { done: true, id, media: mediaPool.get(id) };
						} catch {
							// The file's own card says what went wrong; the others continue.
							results[index] = { done: true };
						}
						flushOrderedPlacements();
					}
				})
			);
			if (imported.length > 0) {
				await associateMediaBatchWithProject(projectId, imported);
			}
		}
		if (isCurrent()) {
			if (options.place && imported.length < media.length) this.showMediaPanel();
			if (options.place && imported.length > 1) void editorCommands.invoke('timeline.zoomToFit');
			for (const file of files) {
				if (captionFileFormat(file.name)) await this.importCaptionFile(file);
			}
		}
		return imported;
	}

	/**
	 * Puts clips on the timeline one after another. Nothing is selected: the frame keeps showing the
	 * start of the video, and on phones no inspector covers it.
	 */
	placeInOrder = (media: readonly MediaMetadata[]): void => {
		for (const item of media) insertMediaInOrder(item);
		editorSession.syncTimelineClock();
		editorSession.scheduleAutosave();
	};

	/**
	 * Adds an SRT or WebVTT file as a caption layer. It starts at the selected clip's first source
	 * frame, else at the sequence start.
	 */
	importCaptionFile = async (file: File): Promise<void> => {
		const selected = editorSelection.itemId
			? timelineStore.itemById.get(editorSelection.itemId)
			: undefined;
		try {
			const id = importCaptionFile(await file.text(), {
				fileName: file.name,
				atFrame:
					selected && (selected.type === 'video' || selected.type === 'audio')
						? captionFileFrameForClip(selected, timelineStore.fps)
						: 0
			});
			editorSession.scheduleAutosave();
			showToast(
				m.video_editor_subtitle_inserted({
					count: timelineStore.itemById.get(id)?.cues?.length ?? 0
				}),
				'success'
			);
		} catch (error) {
			if (!isAbortError(error))
				showToast(toUserMessage(error, m.video_editor_subtitle_import_failed()), 'error');
		}
	};

	/** Picks one SRT or WebVTT file and adds it as a caption layer. */
	importCaptionsFromPicker = async (): Promise<void> => {
		try {
			const handles = await window.showOpenFilePicker?.({
				types: [
					{
						description: m.video_editor_export_subtitles(),
						accept: { 'text/plain': [...CAPTION_FILE_EXTENSIONS] }
					}
				],
				multiple: false
			});
			if (handles?.[0]) await this.importCaptionFile(await handles[0].getFile());
		} catch (error) {
			if (!isAbortError(error))
				showToast(toUserMessage(error, m.video_editor_subtitle_import_failed()), 'error');
		}
	};

	/** Imports the Composer video named by `?source=media:<id>` once per project. */
	importRequestedSource(targetId: string): void {
		const source = this.env.url.searchParams.get('source');
		const workspaceId = this.env.workspaceId;
		if (!this.env.cloudStorage || !workspaceId || !source?.startsWith('media:')) return;
		const key = `${targetId}:${source}`;
		if (this.#sourceImportKey === key) return;
		this.#sourceImportKey = key;
		void this.importComposerVideo(targetId, workspaceId, source.slice(6));
	}

	retryRequestedSource(): void {
		const source = this.env.url.searchParams.get('source');
		const workspaceId = this.env.workspaceId;
		if (source?.startsWith('media:') && workspaceId)
			void this.importComposerVideo(this.env.projectId, workspaceId, source.slice(6));
	}

	/**
	 * Adds a Workspace Media item to the open project's media, once: an item
	 * imported before (tagged with its Workspace Media id) is reused. Cloud
	 * projects store it as a project asset, local projects copy it into the
	 * workspace folder. Resolves with the project media, or null when the
	 * project changed meanwhile.
	 */
	async importWorkspaceMedia(
		workspaceMediaId: string,
		options: { workspaceId?: string; isCurrent?: () => boolean; signal?: AbortSignal } = {}
	): Promise<MediaMetadata | null> {
		const targetId = this.env.projectId;
		const workspaceId = options.workspaceId ?? this.env.workspaceId;
		if (!workspaceId) throw new UserFacingError(m.video_editor_source_import_failed());
		const { signal } = options;
		const projectIsOpen =
			options.isCurrent ??
			(() => this.env.projectId === targetId && editorSession.project?.id === targetId);
		const isCurrent = () => !signal?.aborted && projectIsOpen();
		const sourceTag = `workspace-media:${workspaceMediaId}`;
		const existing = mediaPool.mediaList.find((candidate) => candidate.tags?.includes(sourceTag));
		if (existing) return existing;
		const file = await loadWorkspaceMediaFile(workspaceId, workspaceMediaId, signal);
		if (!isCurrent()) return null;
		if (this.env.cloudStorage) {
			return importCloudProjectAssetFile({
				projectId: targetId,
				repository: this.#repository(workspaceId),
				file,
				isCurrent,
				tags: [sourceTag],
				onUnsupportedAudio: this.dialogs.requestUnsupportedAudioDecision
			});
		}
		const mediaId = await importCopiedFile(file, {
			projectId: targetId,
			tags: [sourceTag],
			signal,
			onUnsupportedAudio: this.dialogs.requestUnsupportedAudioDecision
		});
		return mediaPool.get(mediaId) ?? null;
	}

	async importComposerVideo(
		targetId: string,
		workspaceId: string,
		workspaceMediaId: string
	): Promise<void> {
		this.sourceImportBusy = true;
		this.sourceImportError = '';
		const isCurrent = () =>
			this.env.projectId === targetId && editorSession.project?.id === targetId;
		try {
			const media = await this.importWorkspaceMedia(workspaceMediaId, { workspaceId, isCurrent });
			if (!media || !isCurrent()) return;
			const mediaId = media.id;
			const itemId =
				timelineStore.items.find((item) => item.mediaId === mediaId)?.id ??
				insertMediaAtFrame(media, 0);
			editorSelection.selectItem(itemId);
			editorSession.scheduleAutosave();
			await editorSession.flushAutosave();
			if (!isCurrent()) return;
			const url = new URL(this.env.url.href);
			url.searchParams.delete('source');
			await goto(`${url.pathname}${url.search}`, {
				replace: true,
				reset: false
			});
		} catch (error) {
			if (isCurrent() && !isAbortError(error)) {
				this.sourceImportError = toUserMessage(error, m.video_editor_source_import_failed());
				// The failure sits in the Media panel, where the clip would have appeared.
				this.showMediaPanel();
			}
		} finally {
			if (isCurrent()) this.sourceImportBusy = false;
		}
	}
}
