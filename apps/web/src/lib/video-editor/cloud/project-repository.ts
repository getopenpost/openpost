import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { captureTelemetryEvent } from '@openpost/telemetry';
import { isAudioCodecSupported } from '../media/audio-codec-support';
import { isProResCodec } from '../media/prores-decoder';
import { editorAssetMetadataSchema, type EditorAssetMetadata } from './asset-metadata';
import {
	portableVideoProjectDocument,
	videoProjectMutationOperations,
	VideoProjectMutationOutbox,
	type MutationOutboxStorage,
	type PendingVideoProjectMutation,
	type VideoProjectMutationOperation
} from '@openpost/video-project';
import type { components } from '@openpost/api-contract';
import {
	mediaMetadataQueryOptions,
	mediaQueryKeys,
	videoProjectAssetsQueryOptions,
	videoProjectConflictsQueryOptions,
	videoProjectDetailQueryOptions,
	videoProjectSummariesQueryOptions,
	videoProjectQueryKeys,
	videoProjectRevisionsQueryOptions,
	type VideoHistoryPage
} from '@openpost/query-catalog';
import { z } from 'zod';
import { browser } from '$app/env';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryGET } from '#lib/query/transport.ts';
import { queryClient } from '#lib/query/client.ts';
import { mediaQueryAPI } from '#lib/query/media.ts';
import { videoProjectQueryAPI } from '#lib/query/video-projects.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	cacheCloudProjectDocument,
	offlineMediaURL,
	readOfflineCloudProject
} from './offline-project-cache';

const DEVICE_KEY = 'openpost:video-project-device-id:v1';
const OUTBOX_DATABASE = 'openpost-video-project-sync';
const OUTBOX_STORE = 'state';
const OUTBOX_KEY = 'mutation-outbox-v1';

const pendingVideoProjectMutationSchema = z.object({
	projectId: z.string(),
	batch: z.object({
		workspace_id: z.string(),
		mutation_id: z.string(),
		base_revision: z.number(),
		device_id: z.string().optional(),
		operations: z.array(
			z.object({
				kind: z.enum(['set', 'delete']),
				target: z.string(),
				path: z.string().startsWith('/'),
				value: z.unknown().optional()
			})
		)
	}),
	queuedAt: z.number(),
	attempts: z.number()
});
const cloudDocumentSchema = z.looseObject({});
type CloudVideoProjectDocument = components['schemas']['VideoProjectResponse']['document'];

import type { CloudVideoProject } from './types';
export type { CloudVideoProject };

export class CloudCreationDenied extends Error {
	constructor(
		readonly workspaceId: string,
		readonly reason: 'plan' | 'access'
	) {
		super('Cloud video creation unavailable');
		this.name = 'CloudCreationDenied';
	}
}

export function cloudCreationBlock(workspace: Workspace | null, denied?: CloudCreationDenied) {
	if (!workspace) return;
	if (denied?.workspaceId === workspace.id) return denied.reason;
	if (!workspace.can_edit) return 'access';
	if (workspace.plan_required) return 'plan';
}

export interface CloudVideoProjectSummary extends Omit<CloudVideoProject<object>, 'document'> {
	schemaFamily: string;
}

export interface CloudVideoProjectRevision {
	revision: number;
	parentRevision: number;
	kind: string;
	createdAt: string;
	expiresAt: string;
	checkpointNames: string[];
	checkpoints: Array<{ id: string; name: string }>;
}

export interface CloudVideoProjectConflict {
	id: string;
	name: string;
	createdAt: string;
	deviceId: string;
	baseRevision: number;
	headRevision: number;
	origin: 'this_browser' | 'other_device' | 'unknown';
}

export class CloudVideoProjectConflictError<TDocument extends object> extends Error {
	constructor(
		readonly conflictId: string,
		readonly localDocument: TDocument
	) {
		super('This Cloud Video Project changed elsewhere');
		this.name = 'CloudVideoProjectConflictError';
	}
}

class BrowserMutationStorage implements MutationOutboxStorage {
	constructor(
		private readonly workspaceId: string,
		private readonly projectId: string
	) {}

	private owns(entry: PendingVideoProjectMutation) {
		return entry.projectId === this.projectId && entry.batch.workspace_id === this.workspaceId;
	}

	async load(): Promise<PendingVideoProjectMutation[]> {
		if (!browser) return [];
		const database = await openOutboxDatabase();
		return new Promise((resolve, reject) => {
			const request = database.transaction(OUTBOX_STORE).objectStore(OUTBOX_STORE).get(OUTBOX_KEY);
			database.close();
			request.onsuccess = () => {
				const stored = request.result;
				resolve(
					Array.isArray(stored)
						? stored.filter(isPendingMutation).filter((entry) => this.owns(entry))
						: []
				);
			};
			request.onerror = () =>
				reject(request.error ?? new Error('Could not read the Video Project outbox'));
		});
	}

	async save(entries: PendingVideoProjectMutation[]): Promise<void> {
		if (!browser) return;
		const database = await openOutboxDatabase();
		await new Promise<void>((resolve, reject) => {
			const transaction = database.transaction(OUTBOX_STORE, 'readwrite');
			database.close();
			// Keep the existing on-device format. Merge other projects inside this
			// write transaction so a concurrent save cannot replace their queue.
			const store = transaction.objectStore(OUTBOX_STORE);
			const request = store.get(OUTBOX_KEY);
			request.onsuccess = () => {
				const stored = request.result;
				const others = Array.isArray(stored)
					? stored.filter((entry) => !isPendingMutation(entry) || !this.owns(entry))
					: [];
				store.put([...others, ...entries], OUTBOX_KEY);
			};
			transaction.oncomplete = () => resolve();
			transaction.onerror = () =>
				reject(transaction.error ?? new Error('Could not save the Video Project outbox'));
		});
	}
}

function isPendingMutation(value: unknown): value is PendingVideoProjectMutation {
	return pendingVideoProjectMutationSchema.safeParse(value).success;
}

function openOutboxDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(OUTBOX_DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(OUTBOX_STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () =>
			reject(request.error ?? new Error('Could not open Video Project sync storage'));
	});
}

function deviceId(): string {
	if (!browser) return 'web';
	const current = localStorage.getItem(DEVICE_KEY);
	if (current) return current;
	const created = crypto.randomUUID();
	localStorage.setItem(DEVICE_KEY, created);
	return created;
}

function cloudProjectMetadata(
	raw: Omit<components['schemas']['VideoProjectResponse'], 'document'>
): Omit<CloudVideoProject<object>, 'document'> {
	return {
		id: raw.id,
		workspaceId: raw.workspace_id,
		name: raw.name,
		headRevision: raw.head_revision,
		syncStatus: raw.sync_status,
		attentionReason: raw.attention_reason ?? '',
		trashedAt: raw.trashed_at ?? '',
		updatedAt: raw.updated_at
	};
}

function cloudProject<TDocument extends object>(
	raw: components['schemas']['VideoProjectResponse']
): CloudVideoProject<TDocument> {
	return { ...cloudProjectMetadata(raw), document: documentFromAPI<TDocument>(raw.document) };
}

function documentFromAPI<TDocument extends object>(value: CloudVideoProjectDocument): TDocument {
	const result = cloudDocumentSchema.safeParse(value);
	if (!result.success) throw new Error('Cloud Video Project document must be an object');
	// SAFETY: Zod proved this is a JSON object. The editor validates its versioned document when loading it.
	return result.data as TDocument;
}

export class CloudProjectSourceUploadsPendingError extends Error {}
export class CloudProjectSourceMissingError extends Error {}

export class CloudVideoProjectRepository<TDocument extends object> {
	private readonly queues = new Map<string, VideoProjectMutationOutbox>();

	private outbox(id: string) {
		let queue = this.queues.get(id);
		if (!queue) {
			queue = new VideoProjectMutationOutbox(new BrowserMutationStorage(this.workspaceId, id));
			this.queues.set(id, queue);
		}
		return queue;
	}

	constructor(readonly workspaceId: string) {}

	private invalidateLists(): Promise<void> {
		return queryClient.invalidateQueries({
			queryKey: videoProjectQueryKeys.lists(this.workspaceId),
			refetchType: 'none'
		});
	}

	private async invalidateProjectState(id: string): Promise<void> {
		await Promise.all([
			this.invalidateLists(),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.detail(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.revisions(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.conflicts(this.workspaceId, id),
				refetchType: 'none'
			})
		]);
	}

	async listSummaries(includeTrash = false): Promise<CloudVideoProjectSummary[]> {
		const data = await queryClient.query(
			videoProjectSummariesQueryOptions(videoProjectQueryAPI, this.workspaceId, includeTrash)
		);
		return data.map((project) => ({
			...cloudProjectMetadata(project),
			schemaFamily: project.schema_family
		}));
	}

	async get(id: string): Promise<CloudVideoProject<TDocument>> {
		let data;
		try {
			data = await queryClient.query(
				videoProjectDetailQueryOptions(videoProjectQueryAPI, this.workspaceId, id)
			);
		} catch {
			const offline = await readOfflineCloudProject<TDocument>(this.workspaceId, id);
			if (offline) return offline.project;
			throw new Error('Could not load Cloud Video Project');
		}
		const project = cloudProject<TDocument>(data);
		await cacheCloudProjectDocument(project).catch(() => undefined);
		return project;
	}

	async create(
		name: string,
		document: TDocument,
		options: { sourceProjectId?: string } = {}
	): Promise<CloudVideoProject<TDocument>> {
		return this.createWithId(crypto.randomUUID(), name, document, options);
	}

	async createWithId(
		id: string,
		name: string,
		document: TDocument,
		options: { sourceProjectId?: string } = {}
	): Promise<CloudVideoProject<TDocument>> {
		const portable = portableVideoProjectDocument({ ...document, id });
		const { data, error, response } = await client.POST('/video-projects', {
			body: {
				id,
				workspace_id: this.workspaceId,
				name,
				device_id: deviceId(),
				source_project_id: options.sourceProjectId,
				document: portable
			}
		});
		if (response.status === 404 && options.sourceProjectId) {
			throw new CloudProjectSourceMissingError();
		}
		if (response.status === 409 && options.sourceProjectId) {
			throw new CloudProjectSourceUploadsPendingError();
		}
		if (response.status === 402 || response.status === 403) {
			throw new CloudCreationDenied(this.workspaceId, response.status === 402 ? 'plan' : 'access');
		}
		if (error || !data) throw new Error('Could not create Cloud Video Project');
		queryClient.setQueryData(videoProjectQueryKeys.detail(this.workspaceId, data.id), data);
		await this.invalidateLists();
		captureTelemetryEvent('video project created', {
			source: 'unknown',
			storage: 'cloud'
		});
		return cloudProject<TDocument>(data);
	}

	async save(project: CloudVideoProject<TDocument>, document: TDocument): Promise<void> {
		const portable = portableVideoProjectDocument(document);
		const operations = videoProjectMutationOperations(
			project.document,
			portable
		) satisfies VideoProjectMutationOperation[];
		if (operations.length === 0) return;
		await this.outbox(project.id).enqueue({
			projectId: project.id,
			batch: {
				workspace_id: this.workspaceId,
				mutation_id: crypto.randomUUID(),
				base_revision: project.headRevision,
				device_id: deviceId(),
				operations
			},
			queuedAt: Date.now(),
			attempts: 0
		});
		const results = await this.flush(project.id, portable);
		const latest = results.at(-1);
		if (latest?.outcome === 'conflict') {
			throw new CloudVideoProjectConflictError(latest.conflictId, portable);
		}
		if (latest?.outcome === 'applied') project.headRevision = latest.revision;
		project.document = portable;
	}

	async listRevisions(
		id: string,
		cursor = ''
	): Promise<VideoHistoryPage<CloudVideoProjectRevision>> {
		const data = await queryClient.query(
			videoProjectRevisionsQueryOptions(videoProjectQueryAPI, this.workspaceId, id, cursor)
		);
		return {
			nextCursor: data.nextCursor,
			items: data.items.map((revision) => ({
				revision: revision.revision,
				parentRevision: revision.parent_revision,
				kind: revision.kind,
				createdAt: revision.created_at,
				expiresAt: revision.expires_at ?? '',
				checkpointNames: revision.checkpoint_names ?? [],
				checkpoints: (revision.checkpoints ?? []).map((checkpoint) => ({
					id: checkpoint.id,
					name: checkpoint.name
				}))
			}))
		};
	}

	async listConflicts(
		id: string,
		cursor = ''
	): Promise<VideoHistoryPage<CloudVideoProjectConflict>> {
		const data = await queryClient.query(
			videoProjectConflictsQueryOptions(videoProjectQueryAPI, this.workspaceId, id, cursor)
		);
		let storedDeviceId: string | null;
		try {
			storedDeviceId = browser ? localStorage.getItem(DEVICE_KEY) : null;
		} catch {
			storedDeviceId = null;
		}
		return {
			nextCursor: data.nextCursor,
			items: data.items.map((conflict) => ({
				id: conflict.id,
				name: conflict.name,
				deviceId: conflict.device_id ?? '',
				baseRevision: conflict.base_revision,
				headRevision: conflict.head_revision,
				origin:
					!conflict.device_id || !storedDeviceId
						? 'unknown'
						: conflict.device_id === storedDeviceId
							? 'this_browser'
							: 'other_device',
				createdAt: conflict.created_at
			}))
		};
	}

	// Keep only the open comparison in memory. A query cache entry per inspected
	// revision would retain every timeline the user had opened.
	async historyDocument(
		id: string,
		entry: number | string,
		signal: AbortSignal
	): Promise<TDocument> {
		const query = { workspace_id: this.workspaceId };
		const { data } = await queryGET({
			signal,
			fallback: m.video_editor_history_failed(),
			request: (signal) =>
				typeof entry === 'number'
					? client.GET('/video-projects/{id}/revisions/{revision}', {
							params: { path: { id, revision: entry }, query },
							signal
						})
					: client.GET('/video-projects/{id}/conflicts/{conflict_id}', {
							params: { path: { id, conflict_id: entry }, query },
							signal
						})
		});
		return documentFromAPI<TDocument>(data.document);
	}

	async createCheckpoint(id: string, name: string): Promise<void> {
		const { error } = await client.POST('/video-projects/{id}/checkpoints', {
			params: { path: { id } },
			body: { workspace_id: this.workspaceId, name }
		});
		if (error) throw new Error('Could not create Cloud Video Project checkpoint');
		await queryClient.invalidateQueries({
			queryKey: videoProjectQueryKeys.revisions(this.workspaceId, id),
			refetchType: 'none'
		});
	}

	async deleteCheckpoint(id: string, checkpointId: string): Promise<void> {
		const { error } = await client.DELETE('/video-projects/{id}/checkpoints/{checkpoint_id}', {
			params: {
				path: { id, checkpoint_id: checkpointId },
				query: { workspace_id: this.workspaceId }
			}
		});
		if (error) throw new Error('Could not delete Cloud Video Project checkpoint');
		await queryClient.invalidateQueries({
			queryKey: videoProjectQueryKeys.revisions(this.workspaceId, id),
			refetchType: 'none'
		});
	}

	async restoreRevision(id: string, revision: number): Promise<CloudVideoProject<TDocument>> {
		const { data, error } = await client.POST('/video-projects/{id}/restore-revision', {
			params: { path: { id } },
			body: {
				workspace_id: this.workspaceId,
				revision,
				device_id: deviceId()
			}
		});
		if (error || !data) throw new Error('Could not restore Cloud Video Project revision');
		queryClient.setQueryData(videoProjectQueryKeys.detail(this.workspaceId, id), data);
		await Promise.all([
			this.invalidateLists(),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.revisions(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.conflicts(this.workspaceId, id),
				refetchType: 'none'
			})
		]);
		return cloudProject<TDocument>(data);
	}

	async resolveConflict(
		id: string,
		conflictId: string,
		resolution: 'keep_current' | 'use_conflict'
	): Promise<CloudVideoProject<TDocument>> {
		const { data, error } = await client.POST(
			'/video-projects/{id}/conflicts/{conflict_id}/resolve',
			{
				params: { path: { id, conflict_id: conflictId } },
				body: {
					workspace_id: this.workspaceId,
					resolution,
					device_id: deviceId()
				}
			}
		);
		if (error || !data) throw new Error('Could not resolve Cloud Video Project conflict');
		queryClient.setQueryData(videoProjectQueryKeys.detail(this.workspaceId, id), data);
		await Promise.all([
			this.invalidateLists(),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.revisions(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.conflicts(this.workspaceId, id),
				refetchType: 'none'
			})
		]);
		return cloudProject<TDocument>(data);
	}

	async listMedia(id: string): Promise<MediaMetadata[]> {
		let assetData;
		try {
			assetData = await this.listAssets(id);
		} catch {
			const offline = await readOfflineCloudProject<TDocument>(this.workspaceId, id);
			if (offline) return offline.media;
			throw new Error('Could not load Cloud Video Project assets');
		}
		const readyAssets = assetData.filter(
			(asset): asset is typeof asset & { media_id: string } =>
				asset.status === 'ready' && Boolean(asset.media_id)
		);
		const mediaIds = [...new Set(readyAssets.map((asset) => asset.media_id))];
		if (mediaIds.length === 0) return [];

		const media: MediaMetadata[] = [];
		for (let offset = 0; offset < mediaIds.length; offset += 200) {
			let data;
			try {
				data = await queryClient.query(
					mediaMetadataQueryOptions(
						mediaQueryAPI,
						this.workspaceId,
						mediaIds.slice(offset, offset + 200)
					)
				);
			} catch {
				const offline = await readOfflineCloudProject<TDocument>(this.workspaceId, id);
				if (offline) return offline.media;
				throw new Error('Could not load Cloud Video Project media');
			}
			const metadataById = new Map((data.media ?? []).map((item) => [item.id, item]));
			for (const asset of readyAssets) {
				const item = metadataById.get(asset.media_id);
				if (!item) continue;
				const prepared = editorAssetMetadataSchema.safeParse(asset.preparation.editorMedia);
				const probe = prepared.success ? prepared.data : undefined;
				const mimeType = item.mime_type || asset.mime_type;
				const fileSize = item.size ?? asset.size;
				const duration =
					(item.duration_ms ?? 0) > 0 ? (item.duration_ms ?? 0) / 1000 : (probe?.duration ?? 0);

				const mediaKind =
					probe?.codec === 'lottie' &&
					(mimeType === 'application/zip' || mimeType === 'application/json')
						? 'lottie'
						: mimeType.startsWith('font/')
							? 'font'
							: mimeType.startsWith('audio/')
								? 'audio'
								: mimeType.startsWith('image/')
									? 'image'
									: 'video';
				media.push({
					id: asset.stable_media_id,
					storageType: 'cloud',
					remoteUrl: item.url,
					remoteThumbnailUrl: item.thumbnail_url || item.poster_thumbnail_url || undefined,
					offlineUrl: offlineMediaURL(this.workspaceId, id, asset.stable_media_id),
					contentHash: asset.sha256 || undefined,
					fileName: item.original_filename || asset.original_filename,
					fileSize,
					mimeType,
					duration,
					width: item.width || probe?.width || 0,
					height: item.height || probe?.height || 0,
					rotation: probe?.rotation,
					recordedAt: probe?.recordedAt,
					fps: item.frame_rate || probe?.fps || 0,
					codec:
						mediaKind === 'lottie'
							? 'lottie'
							: item.video_codec || probe?.codec || item.container_format || '',
					bitrate: Math.round((fileSize * 8) / Math.max(1, duration)),
					audioCodec: item.audio_codec || probe?.audioCodec,
					hasAudio: probe?.hasAudio,
					audioCodecSupported: isAudioCodecSupported(item.audio_codec || probe?.audioCodec),
					videoCodecSupported: isProResCodec(item.video_codec || probe?.codec) ? false : undefined,
					lottieTotalFrames: probe?.lottieTotalFrames,
					lottieMarkers: probe?.lottieMarkers,
					animationFrameCount: probe?.animationFrameCount,
					attribution: probe?.attribution,
					tags: [
						...new Set([
							mediaKind,
							...(probe?.tags.filter(
								(tag) => !['audio', 'video', 'image', 'font', 'lottie'].includes(tag)
							) ?? [])
						])
					]
				});
			}
		}
		return media;
	}

	async listAssets(id: string): Promise<components['schemas']['ProjectAssetResponse'][]> {
		return queryClient.query(
			videoProjectAssetsQueryOptions(videoProjectQueryAPI, this.workspaceId, id)
		);
	}

	async deleteAssetForMedia(id: string, stableMediaId: string): Promise<void> {
		const asset = (await this.listAssets(id)).find(
			(candidate) => candidate.stable_media_id === stableMediaId
		);
		if (!asset) return;

		const { error } = await client.DELETE('/video-projects/{id}/assets/{asset_id}', {
			params: {
				path: { id, asset_id: asset.id },
				query: { workspace_id: this.workspaceId }
			}
		});
		if (error) throw new Error('Could not delete Cloud Video Project asset');
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.assets(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: mediaQueryKeys.lists(this.workspaceId),
				refetchType: 'none'
			})
		]);
	}

	/** Renames the Workspace media behind a project asset; the extension stays. */
	async renameMedia(id: string, stableMediaId: string, fileName: string): Promise<void> {
		const asset = (await this.listAssets(id)).find(
			(candidate) => candidate.stable_media_id === stableMediaId
		);
		if (!asset?.media_id) throw new Error('Could not find the Cloud Video Project asset');
		const { error } = await client.PATCH('/media/{id}', {
			params: { path: { id: asset.media_id } },
			body: { original_filename: fileName }
		});
		if (error) throw new Error('Could not rename the Cloud Video Project media');
		await queryClient.invalidateQueries({
			queryKey: mediaQueryKeys.all(this.workspaceId),
			refetchType: 'none'
		});
	}

	async reserveAsset(
		id: string,
		input: {
			stableMediaId: string;
			fileName: string;
			mimeType: string;
			size: number;
			sha256: string;
			mediaMetadata?: EditorAssetMetadata;
		}
	): Promise<string> {
		const { data, error } = await client.POST('/video-projects/{id}/assets', {
			params: { path: { id } },
			body: {
				workspace_id: this.workspaceId,
				stable_media_id: input.stableMediaId,
				original_filename: input.fileName,
				mime_type: input.mimeType,
				size: input.size,
				sha256: input.sha256,
				preparation: input.mediaMetadata
					? {
							editorMedia: editorAssetMetadataSchema.parse({
								version: 1,
								...input.mediaMetadata
							})
						}
					: {},
				device_id: deviceId()
			}
		});
		if (error || !data) throw new Error('Could not reserve Cloud Video Project asset');
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: videoProjectQueryKeys.assets(this.workspaceId, id),
				refetchType: 'none'
			}),
			queryClient.invalidateQueries({
				queryKey: mediaQueryKeys.lists(this.workspaceId),
				refetchType: 'none'
			})
		]);
		return data.id;
	}

	async flush(projectId: string, localDocument?: TDocument) {
		const results = await this.outbox(projectId).drain(async (entry) => {
			const { data, error, response } = await client.POST('/video-projects/{id}/mutations', {
				params: { path: { id: entry.projectId } },
				body: entry.batch
			});
			if ([400, 404, 409, 413, 422].includes(response.status)) return { outcome: 'refused' };
			if (error || !data) throw new UserFacingError(m.video_editor_save_failed_detail());
			await this.invalidateProjectState(entry.projectId);
			return data.outcome === 'conflict'
				? {
						outcome: 'conflict' as const,
						revision: data.revision,
						conflictId: data.conflict_id ?? ''
					}
				: { outcome: 'applied' as const, revision: data.revision };
		});
		if (results.some((result) => result.outcome === 'refused')) {
			if (localDocument) throw new CloudVideoProjectConflictError('', localDocument);
			throw new UserFacingError(m.video_editor_project_update_failed());
		}
		return results;
	}

	async trash(id: string): Promise<void> {
		const { error } = await client.POST('/video-projects/{id}/trash', {
			params: { path: { id } },
			body: { workspace_id: this.workspaceId }
		});
		if (error) throw new Error('Could not move Cloud Video Project to Trash');
		void import('../export/render-ahead/piece-store')
			.then(({ clearRenderAheadProject }) => clearRenderAheadProject(this.workspaceId, id))
			.catch(() => undefined);
		await this.invalidateProjectState(id);
	}

	async restore(id: string): Promise<void> {
		const { error } = await client.POST('/video-projects/{id}/restore', {
			params: { path: { id } },
			body: { workspace_id: this.workspaceId }
		});
		if (error) throw new Error('Could not restore Cloud Video Project');
		await this.invalidateProjectState(id);
	}
}
