/**
 * One-time conversion of a Quick Cut project (local workspace folder or Cloud)
 * into an editor project: sources become media, enabled segments become clips
 * on V1, disabled segments become disabled clips, and markers, transcripts
 * and stream choices carry over. The Quick Cut document stays where it was,
 * hidden from project lists, and the editor project id derives from it so
 * opening the old link again lands on the converted project.
 */
import { z } from 'zod';
import type { PortableQuickCutProjectDocument } from '@openpost/video-project';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { getHandle, getWorkspaceRoot, readJson } from '@openpost/editor-shared/workspace';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { CloudVideoProjectRepository } from '../cloud/project-repository';
import { DEFAULT_TRANSCRIPTION_MODEL } from '../transcript/engine/models';
import {
	captureSourceTranscriptStorage,
	saveSourceTranscript
} from '../workspace-fs/source-transcripts';
import type { SourceRangeClip } from '../timeline/actions/source-ranges';
import type { ProjectSeed, SeedSource } from './seed-project';

const sourceSchema = z
	.object({
		id: z.string().min(1).max(64),
		name: z.string().min(1),
		size: z.number().nonnegative(),
		mimeType: z.string(),
		duration: z.number().nonnegative(),
		lastModified: z.number().optional(),
		selectedVideoTrackIndex: z.number().int().nonnegative().nullable().optional(),
		selectedAudioTrackIndices: z.array(z.number().int().nonnegative()).optional(),
		transcript: z
			.object({
				audioTrackIndex: z.number().int().nonnegative(),
				words: z.array(
					z.object({ text: z.string(), start: z.number(), end: z.number() }).passthrough()
				)
			})
			.optional()
	})
	.passthrough();

const documentSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		sources: z.array(sourceSchema).min(1),
		segments: z.array(
			z
				.object({
					sourceId: z.string(),
					start: z.number().nonnegative(),
					end: z.number().nonnegative(),
					name: z.string().optional(),
					enabled: z.boolean().optional()
				})
				.passthrough()
		),
		markers: z
			.array(z.object({ sourceId: z.string(), time: z.number(), name: z.string() }).passthrough())
			.optional(),
		removeMarkedRanges: z.boolean().optional()
	})
	.passthrough();

export type QuickCutDocument = z.infer<typeof documentSchema>;
type QuickCutSource = QuickCutDocument['sources'][number];

export class QuickCutConversionError extends Error {
	constructor(
		readonly code: 'unreadable' | 'not-found' | 'sources-missing' | 'permission',
		readonly fileNames: string[] = []
	) {
		super(`Quick Cut conversion failed: ${code}`);
		this.name = 'QuickCutConversionError';
	}
}

export function parseQuickCutDocument(value: unknown): QuickCutDocument {
	const parsed = documentSchema.safeParse(value);
	if (!parsed.success) throw new QuickCutConversionError('unreadable');
	return parsed.data;
}

/** The cloud document keeps sources, segments and markers under `timeline`. */
function cloudDocument(document: PortableQuickCutProjectDocument): QuickCutDocument {
	return parseQuickCutDocument({
		id: document.id,
		name: document.name,
		sources: document.timeline?.sources,
		segments: document.timeline?.segments,
		markers: document.timeline?.markers,
		removeMarkedRanges: document.settings?.removeMarkedRanges
	});
}

/** Editor project id for a Quick Cut project: stable, so conversion runs once. */
export function convertedProjectId(quickCutId: string): string {
	const hex = bytesToHex(sha256(new TextEncoder().encode(`openpost:quick-cut:${quickCutId}`)));
	const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

interface QuickCutClip extends SourceRangeClip {
	sourceId: string;
}

/**
 * Clips in output order. "Remove marked ranges" projects kept everything
 * outside their enabled segments, so those become the clips instead.
 */
export function quickCutClips(document: QuickCutDocument): QuickCutClip[] {
	const sourceById = new Map(document.sources.map((source) => [source.id, source]));
	const streams = (
		sourceId: string
	): Pick<SourceRangeClip, 'audioStreamIndex' | 'videoStreamIndex'> => {
		const source = sourceById.get(sourceId);
		const choice: Pick<SourceRangeClip, 'audioStreamIndex' | 'videoStreamIndex'> = {};
		const audio = source?.selectedAudioTrackIndices?.[0];
		if (audio !== undefined) choice.audioStreamIndex = audio;
		const video = source?.selectedVideoTrackIndex;
		if (video !== undefined && video !== null) choice.videoStreamIndex = video;
		return choice;
	};
	if (!document.removeMarkedRanges) {
		return document.segments
			.filter((segment) => sourceById.has(segment.sourceId) && segment.end > segment.start)
			.map((segment) => ({
				sourceId: segment.sourceId,
				start: segment.start,
				end: segment.end,
				name: segment.name,
				disabled: segment.enabled === false ? true : undefined,
				...streams(segment.sourceId)
			}));
	}
	return document.sources.flatMap((source) => {
		const removed = document.segments
			.filter((segment) => segment.sourceId === source.id && segment.enabled !== false)
			.toSorted((left, right) => left.start - right.start);
		const kept: QuickCutClip[] = [];
		let cursor = 0;
		for (const range of removed) {
			if (range.start - cursor >= 0.05)
				kept.push({
					sourceId: source.id,
					start: cursor,
					end: range.start,
					...streams(source.id)
				});
			cursor = Math.max(cursor, range.end);
		}
		if (source.duration - cursor >= 0.05)
			kept.push({
				sourceId: source.id,
				start: cursor,
				end: source.duration,
				...streams(source.id)
			});
		return kept;
	});
}

/** The seed for the editor project: one seed source per clip, sharing files per Quick Cut source. */
export function quickCutSeed(
	document: QuickCutDocument,
	files: ReadonlyMap<string, File>
): Omit<ProjectSeed, 'onImported' | 'signal'> & { sourceIds: string[] } {
	const clips = quickCutClips(document);
	const sources: SeedSource[] = [];
	const sourceIds: string[] = [];
	for (const clip of clips) {
		const file = files.get(clip.sourceId);
		if (!file) continue;
		const { sourceId, ...range } = clip;
		const previous = sources.at(-1);
		if (previous && sourceIds.at(-1) === sourceId) previous.ranges!.push(range);
		else {
			sources.push({ file, ranges: [range] });
			sourceIds.push(sourceId);
		}
	}
	const markers = (document.markers ?? []).flatMap((marker) => {
		const sourceIndex = sourceIds.findIndex(
			(id, index) =>
				id === marker.sourceId &&
				sources[index]!.ranges!.some(
					(range) => marker.time >= range.start && marker.time < range.end
				)
		);
		return sourceIndex < 0 ? [] : [{ sourceIndex, seconds: marker.time, label: marker.name }];
	});
	return {
		id: convertedProjectId(document.id),
		name: document.name,
		sources,
		sourceIds,
		markers,
		snapCutsToKeyframes: true
	};
}

/** Save a Quick Cut source's transcript as the editor's transcript for the imported media. */
export async function carryTranscript(
	source: QuickCutSource | undefined,
	media: MediaMetadata,
	workspaceId: string | undefined
): Promise<void> {
	const transcript = source?.transcript;
	if (!transcript?.words.length) return;
	await saveSourceTranscript({
		media,
		storage: captureSourceTranscriptStorage(workspaceId ?? ''),
		selection: { model: DEFAULT_TRANSCRIPTION_MODEL, quantization: 'hybrid' },
		resolvedModel: DEFAULT_TRANSCRIPTION_MODEL,
		words: transcript.words.map((word) => ({
			text: word.text,
			startSeconds: word.start,
			endSeconds: word.end
		}))
	});
}

export interface LoadedQuickCut {
	document: QuickCutDocument;
	files: Map<string, File>;
	/** Handles that need the person's permission before they can be read. */
	blocked: FileSystemFileHandle[];
}

function quickCutPath(id: string): string[] {
	return [
		'quick-cut',
		'projects',
		`${id.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || 'project'}.json`
	];
}

/** Read a local Quick Cut project and the source files it remembered. */
export async function loadLocalQuickCut(id: string): Promise<LoadedQuickCut> {
	const root = getWorkspaceRoot();
	if (!root) throw new QuickCutConversionError('not-found');
	const raw = await readJson<unknown>(root, quickCutPath(id)).catch(() => null);
	if (!raw) throw new QuickCutConversionError('not-found');
	const document = parseQuickCutDocument(raw);
	const files = new Map<string, File>();
	const blocked: FileSystemFileHandle[] = [];
	for (const source of document.sources) {
		const record = await getHandle('media', `quick-cut:${source.id}`);
		// SAFETY: Quick Cut stored file handles under kind `media`.
		const handle = record?.handle as FileSystemFileHandle | undefined;
		if (!handle) continue;
		try {
			const file = await handle.getFile();
			if (file.size === source.size && file.name === source.name) files.set(source.id, file);
		} catch {
			blocked.push(handle);
		}
	}
	return { document, files, blocked };
}

/** Read a Cloud Quick Cut project and download its sources. */
export async function loadCloudQuickCut(workspaceId: string, id: string): Promise<LoadedQuickCut> {
	const repository = new CloudVideoProjectRepository<PortableQuickCutProjectDocument>(workspaceId);
	const remote = await repository.get(id).catch(() => null);
	if (!remote) throw new QuickCutConversionError('not-found');
	const document = cloudDocument(remote.document);
	const media = await repository.listMedia(id);
	const mediaById = new Map(media.map((entry) => [entry.id, entry]));
	const files = new Map<string, File>();
	for (const source of document.sources) {
		const entry = mediaById.get(source.id);
		const url = entry?.remoteUrl ?? entry?.offlineUrl;
		if (!url) continue;
		const response = await fetch(url, { credentials: 'include' }).catch(() => null);
		if (!response?.ok) continue;
		const blob = await response.blob();
		files.set(
			source.id,
			new File([blob], source.name, {
				type: source.mimeType || blob.type,
				lastModified: source.lastModified
			})
		);
	}
	return { document, files, blocked: [] };
}

/** Whether a converted editor project already exists for this Quick Cut project. */
export async function convertedProjectExists(
	quickCutId: string,
	workspaceId: string | undefined
): Promise<boolean> {
	const id = convertedProjectId(quickCutId);
	if (workspaceId) {
		return new CloudVideoProjectRepository<object>(workspaceId)
			.get(id)
			.then(() => true)
			.catch(() => false);
	}
	const { getProject } = await import('../workspace-fs/projects');
	return (await getProject(id).catch(() => undefined)) !== undefined;
}
