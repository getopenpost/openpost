import type { MediaMetadata } from '@openpost/editor-shared/media';
import { hashBlob } from '@openpost/editor-shared/project-bundle';
import type { TranscriptWord } from '../transcript/cues';
import type { SourceRange } from '../timeline/source-range';
import { normalizeTranscriptWords } from '../transcript/source-transcript-model';
import type {
	TranscriptionModel,
	TranscriptionQuantization,
	TranscriptionSelection
} from '@openpost/editor-shared/transcript';
import {
	readJson,
	removeEntry,
	WorkspaceFileCorruptError,
	writeJsonAtomic
} from '@openpost/editor-shared/workspace';
import { sourceTranscriptPath } from '@openpost/editor-shared/workspace';
import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	type QueryMutationSession
} from '#lib/query/authorization-boundary.ts';

export type SourceTranscriptStorage =
	| { kind: 'local'; root: FileSystemDirectoryHandle | null }
	| { kind: 'cloud'; workspaceId: string; actorId: string; session: QueryMutationSession };

export function captureSourceTranscriptStorage(workspaceId = ''): SourceTranscriptStorage {
	if (!workspaceId) return { kind: 'local', root: getWorkspaceRoot() };
	const session = captureQueryMutationSession();
	const actorId = session.authorizationIdentity?.userID;
	if (!actorId) throw new Error('Cloud transcript storage requires a signed-in account.');
	return { kind: 'cloud', workspaceId, actorId, session };
}

async function sourceTranscriptRoot(
	storage: SourceTranscriptStorage,
	signal?: AbortSignal
): Promise<FileSystemDirectoryHandle> {
	assertSourceTranscriptStorageCurrent(storage, signal);
	if (storage.kind === 'local') {
		if (!storage.root) throw new Error('Local transcript storage requires a workspace folder.');
		return storage.root;
	}
	const browserRoot = await navigator.storage.getDirectory();
	const transcripts = await browserRoot.getDirectoryHandle('openpost-source-transcripts', {
		create: true
	});
	const actor = await transcripts.getDirectoryHandle(storage.actorId, { create: true });
	const workspace = await actor.getDirectoryHandle(storage.workspaceId, { create: true });
	assertSourceTranscriptStorageCurrent(storage, signal);
	return workspace;
}

function assertSourceTranscriptStorageCurrent(
	storage: SourceTranscriptStorage,
	signal?: AbortSignal
): void {
	signal?.throwIfAborted();
	if (storage.kind === 'cloud' && !queryMutationSessionIsCurrent(storage.session)) {
		throw new DOMException('Transcription session changed', 'AbortError');
	}
}

export interface SourceTranscript {
	schemaVersion: 1;
	mediaId: string;
	contentHash?: string;
	sourceFileSize: number;
	sourceLastModified?: number;
	/** What the linked recording held, to recognise it after it is saved again. */
	sourceDigest?: string;
	model: TranscriptionModel;
	resolvedModel: TranscriptionModel;
	language?: string;
	quantization: TranscriptionQuantization;
	words: TranscriptWord[];
	/** Source windows that were transcribed. Absent in older files, which cover the whole media. */
	coveredRanges?: SourceRange[];
	/**
	 * Speech the audio signal detected inside the covered windows. Coverage checks compare it
	 * with the words. Absent when the signal could not be analyzed.
	 */
	speechRanges?: SourceRange[];
	createdAt: number;
	updatedAt: number;
}

export interface SaveSourceTranscriptInput {
	media: MediaMetadata;
	selection: TranscriptionSelection;
	resolvedModel: TranscriptionModel;
	words: TranscriptWord[];
	coveredRanges?: SourceRange[];
	speechRanges?: SourceRange[];
	createdAt?: number;
	storage?: SourceTranscriptStorage;
	signal?: AbortSignal;
}

export function sourceTranscriptMatchesMedia(
	transcript: SourceTranscript,
	media: MediaMetadata
): boolean {
	if (transcript.mediaId !== media.id || transcript.sourceFileSize !== media.fileSize) return false;
	if (transcript.contentHash && media.contentHash)
		return transcript.contentHash === media.contentHash;
	return (
		transcript.sourceLastModified === undefined ||
		media.fileLastModified === undefined ||
		transcript.sourceLastModified === media.fileLastModified
	);
}

export function sourceTranscriptMatchesSelection(
	transcript: SourceTranscript,
	selection: TranscriptionSelection
): boolean {
	return (
		transcript.model === selection.model &&
		transcript.language === selection.language &&
		transcript.quantization === selection.quantization
	);
}

export async function getSourceTranscript(
	mediaId: string,
	storage = captureSourceTranscriptStorage()
): Promise<SourceTranscript | null> {
	try {
		const transcript = await readJson<SourceTranscript>(
			await sourceTranscriptRoot(storage),
			sourceTranscriptPath(mediaId)
		);
		assertSourceTranscriptStorageCurrent(storage);
		return transcript?.schemaVersion === 1 && transcript.mediaId === mediaId
			? { ...transcript, words: normalizeTranscriptWords(transcript.words) }
			: null;
	} catch (error) {
		if (error instanceof WorkspaceFileCorruptError) return null;
		throw error;
	}
}

const DIGEST_BYTES = 32 * 1024 * 1024;
const DIGEST_PIECES = 256;

/** Everything in a small file, and evenly spread pieces of a large one. */
function digestOf(file: Blob): Promise<string> {
	if (file.size <= DIGEST_BYTES) return hashBlob(file);
	const piece = DIGEST_BYTES / DIGEST_PIECES;
	const step = (file.size - piece) / (DIGEST_PIECES - 1);
	return hashBlob(
		new Blob([
			String(file.size),
			...Array.from({ length: DIGEST_PIECES }, (_, index) => {
				const start = Math.floor(index * step);
				return file.slice(start, start + piece);
			})
		])
	);
}

/** The digest of a linked recording, unless its file is no longer the one the words came from. */
async function linkedSourceDigest(
	media: MediaMetadata,
	previous: SourceTranscript | null
): Promise<string | undefined> {
	if (media.storageType !== 'handle' || !media.fileHandle) return undefined;
	if (previous?.sourceDigest && sourceTranscriptMatchesMedia(previous, media))
		return previous.sourceDigest;
	try {
		const file = await media.fileHandle.getFile();
		return file.size === media.fileSize && file.lastModified === media.fileLastModified
			? await digestOf(file)
			: undefined;
	} catch {
		return undefined;
	}
}

export async function saveSourceTranscript(
	input: SaveSourceTranscriptInput
): Promise<SourceTranscript> {
	const now = Date.now();
	const storage = input.storage ?? captureSourceTranscriptStorage();
	const root = await sourceTranscriptRoot(storage, input.signal);
	const previous = await getSourceTranscript(input.media.id, storage);
	const sourceDigest = await linkedSourceDigest(input.media, previous);
	const transcript: SourceTranscript = {
		schemaVersion: 1,
		mediaId: input.media.id,
		contentHash: input.media.contentHash,
		sourceFileSize: input.media.fileSize,
		sourceLastModified: input.media.fileLastModified,
		...(sourceDigest && { sourceDigest }),
		model: input.selection.model,
		resolvedModel: input.resolvedModel,
		language: input.selection.language,
		quantization: input.selection.quantization,
		words: normalizeTranscriptWords(input.words),
		...(input.coveredRanges && { coveredRanges: input.coveredRanges }),
		...(input.speechRanges && { speechRanges: input.speechRanges }),
		createdAt: input.createdAt ?? previous?.createdAt ?? now,
		updatedAt: now
	};
	assertSourceTranscriptStorageCurrent(storage, input.signal);
	await writeJsonAtomic(root, sourceTranscriptPath(input.media.id), transcript);
	assertSourceTranscriptStorageCurrent(storage, input.signal);
	return transcript;
}

/**
 * Keeps the words of a file that was saved again without a change to its contents. Returns whether
 * they still belong to it.
 */
export async function carrySourceTranscript(
	previous: MediaMetadata,
	updated: MediaMetadata,
	file: Blob,
	storage = captureSourceTranscriptStorage()
): Promise<boolean> {
	if (previous.fileSize !== updated.fileSize) return false;
	const transcript = await getSourceTranscript(previous.id, storage);
	if (!transcript?.sourceDigest || !sourceTranscriptMatchesMedia(transcript, previous))
		return false;
	if ((await digestOf(file)) !== transcript.sourceDigest) return false;
	const root = await sourceTranscriptRoot(storage);
	assertSourceTranscriptStorageCurrent(storage);
	await writeJsonAtomic(root, sourceTranscriptPath(previous.id), {
		...transcript,
		contentHash: updated.contentHash,
		sourceFileSize: updated.fileSize,
		sourceLastModified: updated.fileLastModified
	} satisfies SourceTranscript);
	return true;
}

export async function deleteSourceTranscript(
	mediaId: string,
	storage = captureSourceTranscriptStorage()
): Promise<void> {
	const root = await sourceTranscriptRoot(storage);
	assertSourceTranscriptStorageCurrent(storage);
	await removeEntry(root, sourceTranscriptPath(mediaId));
}
