/*
 * Shared lookup of imported project media by id, connected-folder path or
 * file name, with connected-folder suggestions when a file has not been
 * imported yet. Shared by `timeline.assemble` and `timeline.place`.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { findFolderMediaMatches } from './folder-media';
import { mediaPool } from './pool.svelte';

/** Find project media by id, by path in the connected folder, or by file name. */
export function projectMediaByReference(reference: string): MediaMetadata[] {
	const direct = mediaPool.get(reference);
	if (direct) return [direct];
	const wanted = reference.normalize('NFC');
	const all = mediaPool.order.flatMap((id) => mediaPool.get(id) ?? []);
	const atPath = all.filter((media) => media.sourcePath?.normalize('NFC') === wanted);
	return atPath.length ? atPath : all.filter((media) => media.fileName.normalize('NFC') === wanted);
}

/** Check the connected folder for references that are not yet in the project. */
export async function findMissingFolderMediaMatches(
	references: readonly string[]
): Promise<Map<string, string[]>> {
	if (!getWorkspaceRoot()) return new Map();
	const missing = [...new Set(references)].filter(
		(reference) => projectMediaByReference(reference).length === 0
	);
	if (missing.length === 0) return new Map();
	return findFolderMediaMatches(missing);
}

/** Resolve one media reference or return a clear problem message for the caller. */
export function resolveProjectMediaRef(
	reference: string,
	folderMatches?: ReadonlyMap<string, string[]>
): { media: MediaMetadata; problem?: undefined } | { media: null; problem: string } {
	const named = projectMediaByReference(reference);
	if (named.length === 1 && named[0]) return { media: named[0] };
	const matchedPaths = folderMatches?.get(reference);
	if (named.length > 1) {
		return {
			media: null,
			problem: `several files are named "${reference}"; use the media_id or folder path`
		};
	}
	if (matchedPaths && matchedPaths.length === 1) {
		return {
			media: null,
			problem: `"${reference}" is not in the project, but "${matchedPaths[0]}" is in the connected folder; call media.importFolder first`
		};
	}
	if (matchedPaths && matchedPaths.length > 1) {
		return {
			media: null,
			problem: `"${reference}" is not in the project, but matching files exist in the connected folder (${matchedPaths.join(', ')}); call media.importFolder first`
		};
	}
	return {
		media: null,
		problem: `"${reference}" is not in the project; media_library lists it, media.importFolder adds files`
	};
}
