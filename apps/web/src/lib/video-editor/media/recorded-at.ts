/** When a recording started, from what its container says. */

/** Seconds from the MP4 epoch (1904) to the Unix epoch. */
const MP4_EPOCH_SECONDS = 2_082_844_800;
const DAY_MS = 86_400_000;
const MAX_BOXES = 200;

/** Clocks that were never set say 1904 or 1970. A date in the future is wrong as well. */
function plausible(time: number): boolean {
	return (
		Number.isFinite(time) && new Date(time).getUTCFullYear() > 1971 && time < Date.now() + DAY_MS
	);
}

async function readView(blob: Blob, start: number, length: number): Promise<DataView> {
	return new DataView(await blob.slice(start, start + length).arrayBuffer());
}

interface Box {
	type: string;
	start: number;
	end: number;
}

/** Walks box headers only, so the media data is never read. */
async function findBox(blob: Blob, type: string, from: number, to: number): Promise<Box | null> {
	let position = from;
	for (let count = 0; count < MAX_BOXES && position + 8 <= to; count++) {
		const view = await readView(blob, position, 16);
		if (view.byteLength < 8) return null;
		const name = String.fromCharCode(
			...Array.from({ length: 4 }, (_, at) => view.getUint8(4 + at))
		);
		let size = view.getUint32(0);
		let header = 8;
		if (size === 1) {
			if (view.byteLength < 16) return null;
			size = Number(view.getBigUint64(8));
			header = 16;
		} else if (size === 0) size = to - position;
		if (size < header) return null;
		if (name === type)
			return { type, start: position + header, end: Math.min(to, position + size) };
		position += size;
	}
	return null;
}

/** Creation time in an MP4 or MOV movie header, in milliseconds since 1970. */
async function movieCreationTime(blob: Blob): Promise<number | null> {
	const movie = await findBox(blob, 'moov', 0, blob.size);
	const header = movie && (await findBox(blob, 'mvhd', movie.start, movie.end));
	if (!header) return null;
	const view = await readView(blob, header.start, 12);
	if (view.byteLength < 12) return null;
	const seconds = view.getUint8(0) === 1 ? Number(view.getBigUint64(4)) : view.getUint32(4);
	return seconds === 0 ? null : (seconds - MP4_EPOCH_SECONDS) * 1000;
}

/**
 * ISO time, or undefined when the file does not say. A tag with a time of day
 * wins, because phones keep the original moment there when a clip is exported
 * again. A tag that is only a date gives way to the movie header.
 */
export async function readRecordedAt(
	blob: Blob,
	tag: Date | undefined
): Promise<string | undefined> {
	const tagged = tag?.getTime() ?? Number.NaN;
	if (plausible(tagged) && tagged % DAY_MS !== 0) return new Date(tagged).toISOString();
	const created = await movieCreationTime(blob);
	if (created !== null && plausible(created)) return new Date(created).toISOString();
	return plausible(tagged) ? new Date(tagged).toISOString() : undefined;
}
