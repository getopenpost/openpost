/**
 * Storage-agnostic operations on stored Video Editor projects, shared by the
 * start page and the open editor. Local projects live in the projects folder
 * on this device and need the workspace gate to be ready; cloud projects live
 * in OpenPost and need the Workspace id.
 */
import { readBlob, writeBlob } from '@openpost/editor-shared/workspace';
import { associateMediaWithProject, getProjectMediaIds } from '../workspace-fs/project-media';
import { projectThumbnailPath } from '@openpost/editor-shared/workspace';
import { createProject, deleteProject, getProject, updateProject } from '../workspace-fs/projects';
import { requireWorkspaceRoot } from '@openpost/editor-shared/workspace';
import type { BundleProgress } from '@openpost/editor-shared/project-bundle';
import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { saveProjectBundle } from '../project-bundle/bundle-export';
import {
	CloudProjectSourceUploadsPendingError,
	CloudVideoProjectRepository
} from '../cloud/project-repository';
import { saveCloudProjectBundle } from '../cloud/export-project-bundle';
import { removeCloudProjectOfflineCopy } from '../cloud/offline-project-cache';
import { restoreProject, softDeleteProject } from '../workspace-fs/trash';
import { cloneProjectDocument } from './project-clone';
import { buildProjectSettingsUpdate, type ProjectSettingsInput } from './project-details';
import type { ProjectStorage } from './project-list';
import type { ProjectCreationSettings } from './project-presets';
import type { Project } from './types';

interface ProjectOperationsRuntime {
	getProject(id: string): Promise<Project | undefined>;
	createProject(project: Project): Promise<Project>;
	deleteProject(id: string): Promise<void>;
	updateProject(id: string, updates: Partial<Project>): Promise<Project>;
	getMediaIds(projectId: string): Promise<string[]>;
	associateMedia(projectId: string, mediaId: string): Promise<void>;
	readThumbnail(projectId: string): Promise<Blob | null>;
	writeThumbnail(projectId: string, thumbnail: Blob): Promise<void>;
}

function createProjectOperations(runtime: ProjectOperationsRuntime) {
	async function duplicateProjectWithMedia(projectId: string, name?: string): Promise<Project> {
		const source = await runtime.getProject(projectId);
		if (!source) throw new Error(`Project not found: ${projectId}`);
		const duplicate = cloneProjectDocument(source, { name: name?.trim() || undefined });
		let created = false;
		try {
			await runtime.createProject(duplicate);
			created = true;
			for (const mediaId of await runtime.getMediaIds(source.id)) {
				await runtime.associateMedia(duplicate.id, mediaId);
			}

			const thumbnail = await runtime.readThumbnail(source.id);
			if (thumbnail) {
				await runtime.writeThumbnail(duplicate.id, thumbnail);
				const thumbnailId = `project:${duplicate.id}:cover`;
				await runtime.updateProject(duplicate.id, { thumbnailId });
				duplicate.thumbnailId = thumbnailId;
			}

			return duplicate;
		} catch (error) {
			if (created) await runtime.deleteProject(duplicate.id).catch(() => undefined);
			throw error;
		}
	}

	return { duplicateProjectWithMedia };
}

const productionRuntime: ProjectOperationsRuntime = {
	getProject,
	createProject,
	deleteProject,
	updateProject,
	getMediaIds: getProjectMediaIds,
	associateMedia: associateMediaWithProject,
	readThumbnail: (projectId) => readBlob(requireWorkspaceRoot(), projectThumbnailPath(projectId)),
	writeThumbnail: (projectId, thumbnail) =>
		writeBlob(requireWorkspaceRoot(), projectThumbnailPath(projectId), thumbnail)
};

const { duplicateProjectWithMedia } = createProjectOperations(productionRuntime);

export interface StoredProjectRef {
	projectId: string;
	storage: ProjectStorage;
	/** OpenPost Workspace id. Required for cloud projects, ignored for local ones. */
	workspaceId: string;
}

const cloudRepositories = new Map<string, CloudVideoProjectRepository<Project>>();

/** One repository per Workspace, so every caller shares its mutation outbox. */
export function cloudProjectRepository(workspaceId: string): CloudVideoProjectRepository<Project> {
	if (!workspaceId) throw new Error('Cloud projects need an OpenPost Workspace.');
	let repository = cloudRepositories.get(workspaceId);
	if (!repository) {
		repository = new CloudVideoProjectRepository<Project>(workspaceId);
		cloudRepositories.set(workspaceId, repository);
	}
	return repository;
}

/** Create a blank project and return its id. */
const NEW_VIDEO_STORAGE_KEY = 'openpost:video-editor:new-video-storage';

/** Where new videos go by default: the last choice in New video, else the cloud. */
export function rememberedNewVideoStorage(): ProjectStorage {
	try {
		return localStorage.getItem(NEW_VIDEO_STORAGE_KEY) === 'local' ? 'local' : 'cloud';
	} catch {
		return 'cloud';
	}
}

export function rememberNewVideoStorage(storage: ProjectStorage): void {
	try {
		localStorage.setItem(NEW_VIDEO_STORAGE_KEY, storage);
	} catch {
		// Remembering the choice is a convenience; private windows may block storage.
	}
}

interface NewVideoProject {
	name: string;
	settings: ProjectCreationSettings;
	storage: ProjectStorage;
	workspaceId: string;
	/** Id for a cloud project. Asking again with the same id returns the same project. */
	cloudId?: string;
}

export async function createVideoProject(options: NewVideoProject): Promise<string> {
	const { createBlankProject } = await import('./defaults');
	const project = createBlankProject(
		options.name.trim() || m.video_editor_project_untitled(),
		options.settings
	);
	if (options.storage === 'cloud') {
		const created = await cloudProjectRepository(options.workspaceId).createWithId(
			options.cloudId ?? crypto.randomUUID(),
			project.name,
			project
		);
		return created.id;
	}
	await createProject(project);
	return project.id;
}

/**
 * Creates projects for one form or page. When an answer gets lost the project
 * may exist already, so pressing Create again asks for that one instead of
 * making a second. Another name, format or Workspace is a new project.
 */
export function createVideoProjectOnce(): (options: NewVideoProject) => Promise<string> {
	let unanswered: { request: string; cloudId: string } | undefined;
	return async (options) => {
		const request = JSON.stringify([options.workspaceId, options.name.trim(), options.settings]);
		if (unanswered?.request !== request) unanswered = { request, cloudId: crypto.randomUUID() };
		const id = await createVideoProject({ ...options, cloudId: unanswered.cloudId });
		unanswered = undefined;
		return id;
	};
}

/** The stored project document (cloud documents come from the server or the offline copy). */
export async function readStoredProject(ref: StoredProjectRef): Promise<Project> {
	if (ref.storage === 'cloud') {
		return (await cloudProjectRepository(ref.workspaceId).get(ref.projectId)).document;
	}
	const project = await getProject(ref.projectId);
	if (!project) throw new Error(`Project not found: ${ref.projectId}`);
	return project;
}

async function updateStoredProject(
	ref: StoredProjectRef,
	change: (project: Project) => Partial<Project>
): Promise<void> {
	if (ref.storage === 'local') {
		const project = await getProject(ref.projectId);
		if (!project) throw new Error(`Project not found: ${ref.projectId}`);
		await updateProject(ref.projectId, change(project));
		return;
	}
	const repository = cloudProjectRepository(ref.workspaceId);
	const current = await repository.get(ref.projectId);
	// The server derives the project name from the saved document.
	await repository.save(current, {
		...current.document,
		...change(current.document),
		updatedAt: Date.now()
	});
}

export function renameStoredProject(ref: StoredProjectRef, name: string): Promise<void> {
	const trimmed = name.trim();
	if (!trimmed) return Promise.reject(new RangeError('Project names cannot be empty.'));
	return updateStoredProject(ref, () => ({ name: trimmed }));
}

export function saveStoredProjectSettings(
	ref: StoredProjectRef,
	input: ProjectSettingsInput
): Promise<void> {
	return updateStoredProject(ref, (project) => {
		const update = buildProjectSettingsUpdate(project, input);
		if (!update) throw new RangeError('Project settings are invalid.');
		return update;
	});
}

/** Move to trash. Both storages keep trashed projects for 30 days, so callers offer Undo. */
export async function trashStoredProject(ref: StoredProjectRef): Promise<void> {
	if (ref.storage === 'local') {
		await softDeleteProject(ref.projectId);
		return;
	}
	await cloudProjectRepository(ref.workspaceId).trash(ref.projectId);
	await removeCloudProjectOfflineCopy(ref.workspaceId, ref.projectId).catch(() => undefined);
}

export async function restoreStoredProject(ref: StoredProjectRef): Promise<void> {
	if (ref.storage === 'local') await restoreProject(ref.projectId);
	else await cloudProjectRepository(ref.workspaceId).restore(ref.projectId);
}

/**
 * Duplicate a project in the same storage and return the copy's id and name.
 * Local copies share the source's media files. Cloud copies reference the
 * source's uploaded assets on the server, so a cloud project whose uploads are
 * still running cannot be copied yet; that throws a `UserFacingError`.
 */
export async function duplicateProject(
	options: StoredProjectRef & { name?: string }
): Promise<{ projectId: string; name: string }> {
	if (options.storage === 'local') {
		const source = await getProject(options.projectId);
		const copy = await duplicateProjectWithMedia(
			options.projectId,
			options.name?.trim() || m.image_editor_layer_copy_name({ name: source?.name ?? '' })
		);
		return { projectId: copy.id, name: copy.name };
	}
	const repository = cloudProjectRepository(options.workspaceId);
	const source = await repository.get(options.projectId);
	const name =
		options.name?.trim() || m.image_editor_layer_copy_name({ name: source.document.name });
	try {
		const created = await repository.create(name, cloneProjectDocument(source.document, { name }), {
			sourceProjectId: options.projectId
		});
		return { projectId: created.id, name };
	} catch (error) {
		if (error instanceof CloudProjectSourceUploadsPendingError) {
			throw new UserFacingError(m.video_editor_project_duplicate_uploads_pending(), {
				cause: error
			});
		}
		throw error;
	}
}

/** Save a portable project file (.openpost.zip with its media) through the browser's save flow. */
export async function exportProjectFile(
	options: StoredProjectRef & {
		name: string;
		onProgress?: (progress: BundleProgress) => void;
		signal?: AbortSignal;
	}
): Promise<void> {
	if (options.storage === 'cloud') {
		await saveCloudProjectBundle(
			cloudProjectRepository(options.workspaceId),
			options.projectId,
			options.name,
			options.onProgress,
			options.signal
		);
		return;
	}
	await saveProjectBundle(options.projectId, options.name, options.onProgress, options.signal);
}
