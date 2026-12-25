/** Listening to a long file once is enough: its features are kept with the other derived media. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { readOpfsBlob, removeOpfsEntry, writeOpfsBlob } from '../../media/opfs-cache';
import { BANDS, HOP_SECONDS } from './features';
import type { FeaturesResult } from './features.worker';
import type { MatchedRecordings } from './match-recordings';

const KIND = 'sound-features';
const MATCH_KIND = 'sound-matches';
/** Raise when listening or matching answers differently. */
const VERSION = 1;

/** Changes whenever the media's bytes may have. */
function sourceKey(media: MediaMetadata): string {
	return `${VERSION}-${media.contentHash ?? `${media.fileSize}-${media.fileLastModified ?? 0}`}`;
}

/** Undefined when nothing is stored. An empty file means the source has no sound. */
export async function readFeatures(media: MediaMetadata): Promise<FeaturesResult | undefined> {
	const blob = await readOpfsBlob(KIND, media.id, sourceKey(media));
	if (!blob) return undefined;
	const values = new Int8Array(await blob.arrayBuffer());
	if (values.length === 0) return null;
	return values.length % BANDS === 0
		? { hopSeconds: HOP_SECONDS, frames: values.length / BANDS, values }
		: undefined;
}

/** Storage can be full or unavailable. Then the next run listens again. */
export async function storeFeatures(media: MediaMetadata, features: FeaturesResult): Promise<void> {
	try {
		const values = features ? new Uint8Array(features.values) : new Uint8Array();
		await removeOpfsEntry(KIND, media.id);
		await writeOpfsBlob(KIND, media.id, sourceKey(media), new Blob([values]));
	} catch {
		await removeOpfsEntry(KIND, media.id);
	}
}

export function clearSoundFeatures(mediaId: string): Promise<void> {
	return removeOpfsEntry(KIND, mediaId);
}

/** One name for a set of files, short enough for a file system whatever its size. */
export async function matchKey(media: MediaMetadata[]): Promise<string> {
	const names = media.map((item) => `${item.id}:${item.recordedAt ?? ''}:${sourceKey(item)}`);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(names.join('|')));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function readMatch(key: string): Promise<MatchedRecordings | null> {
	const blob = await readOpfsBlob(MATCH_KIND, key, `${VERSION}`);
	if (!blob) return null;
	try {
		return JSON.parse(await blob.text());
	} catch {
		// Written halfway when the page closed.
		return null;
	}
}

export async function storeMatch(key: string, result: MatchedRecordings): Promise<void> {
	try {
		await writeOpfsBlob(MATCH_KIND, key, `${VERSION}`, new Blob([JSON.stringify(result)]));
	} catch {
		await removeOpfsEntry(MATCH_KIND, key);
	}
}
