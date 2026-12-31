/** OPFS filmstrip persistence with ImageBitmap and object-URL hydration. */
import { getOpfsCacheDirectory, writeOpfsBlob } from './opfs-cache';

export interface PersistedFilmstripFrame {
	index: number;
	url: string | null;
	bitmap?: ImageBitmap;
}

export interface PersistedFilmstripStore {
	readonly sortedIndices: readonly number[];
	readonly indexSet: ReadonlySet<number>;
	loadFrames(indices: readonly number[]): Promise<PersistedFilmstripFrame[]>;
}

export async function saveFilmstripFrame(
	mediaId: string,
	index: number,
	blob: Blob
): Promise<void> {
	await writeOpfsBlob('filmstrips', mediaId, `${index}.frame`, blob);
}

export async function saveFilmstripIndex(mediaId: string, indices: number[]): Promise<void> {
	await writeOpfsBlob(
		'filmstrips',
		mediaId,
		'index.json',
		new Blob([JSON.stringify({ version: 1, indices })], { type: 'application/json' })
	);
}

async function decodePersistedFrame(
	dir: FileSystemDirectoryHandle,
	index: number,
	keepObjectUrl: boolean
): Promise<PersistedFilmstripFrame | null> {
	let blob: Blob;
	try {
		blob = await (await dir.getFileHandle(`${index}.frame`)).getFile();
	} catch {
		return null;
	}
	let bitmap: ImageBitmap | undefined;
	try {
		bitmap = await createImageBitmap(blob);
	} catch {
		bitmap = undefined;
	}
	// Keep an object URL on the first frame (used as a media thumbnail fallback)
	// and whenever bitmap decoding failed; skipping redundant URLs avoids hundreds
	// of synchronous createObjectURL calls per clip on open.
	const url = keepObjectUrl || !bitmap ? URL.createObjectURL(blob) : null;
	return { index, url, bitmap };
}

/**
 * Open a media item's persisted filmstrip directory once so frames can be
 * hydrated on demand for the visible timeline window instead of decoding all
 * persisted frames on project open.
 */
export async function openPersistedFilmstrip(
	mediaId: string
): Promise<PersistedFilmstripStore | null> {
	const dir = await getOpfsCacheDirectory('filmstrips', mediaId, false);
	if (!dir) return null;
	let indexBlob: Blob;
	try {
		indexBlob = await (await dir.getFileHandle('index.json')).getFile();
	} catch {
		return null;
	}
	let rawIndices: number[];
	try {
		const parsed = JSON.parse(await indexBlob.text());
		rawIndices = Array.isArray(parsed.indices) ? parsed.indices.filter(Number.isInteger) : [];
	} catch {
		return null;
	}
	if (rawIndices.length === 0) return null;
	const sortedIndices = [...new Set(rawIndices)].sort((a, b) => a - b);
	const indexSet = new Set(sortedIndices);
	const firstIndex = sortedIndices[0]!;

	return {
		sortedIndices,
		indexSet,
		async loadFrames(indices: readonly number[]): Promise<PersistedFilmstripFrame[]> {
			const frames = await Promise.all(
				indices.map((index) => decodePersistedFrame(dir, index, index === firstIndex))
			);
			const restored: PersistedFilmstripFrame[] = [];
			for (let i = 0; i < frames.length; i++) {
				const frame = frames[i];
				if (frame) restored.push(frame);
			}
			return restored;
		}
	};
}
