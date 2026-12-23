/** Reads a media file in large blocks. Exports take its packets in order, thousands of them. */
import { CustomSource } from 'mediabunny';

const BLOCK_BYTES = 1024 * 1024;
/** Enough for a sound and a picture track that are read at different places. */
const MAX_BLOCKS = 4;

/** Each block is one read, and the one after it is requested while it is used. */
export function blockSource(blob: Blob): CustomSource {
	const blocks = new Map<number, Promise<Uint8Array>>();
	const load = (index: number): Promise<Uint8Array> => {
		const start = index * BLOCK_BYTES;
		const block =
			blocks.get(index) ??
			blob
				.slice(start, start + BLOCK_BYTES)
				.arrayBuffer()
				.then((buffer) => new Uint8Array(buffer));
		// Last in the map is last to be dropped.
		blocks.delete(index);
		blocks.set(index, block);
		if (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value!);
		return block;
	};
	let lastBlock = -1;
	return new CustomSource({
		getSize: () => blob.size,
		read: async (start, end) => {
			const first = Math.floor(start / BLOCK_BYTES);
			const last = Math.floor((end - 1) / BLOCK_BYTES);
			const wanted = Array.from({ length: last - first + 1 }, (_, index) => load(first + index));
			const next = last + 1;
			if (last === lastBlock + 1 && next * BLOCK_BYTES < blob.size)
				// A failed read is reported by the request that needs it.
				load(next).catch(() => blocks.delete(next));
			lastBlock = last;
			const offset = start - first * BLOCK_BYTES;
			if (first === last) return (await wanted[0]!).subarray(offset, offset + end - start);
			const joined = new Uint8Array(end - start);
			for (const [index, block] of (await Promise.all(wanted)).entries()) {
				const at = index * BLOCK_BYTES - offset;
				const from = Math.max(0, -at);
				joined.set(block.subarray(from, from + joined.length - at - from), at + from);
			}
			return joined;
		},
		dispose: () => blocks.clear(),
		// The blocks above are the cache; a second one would hold the same bytes again.
		maxCacheSize: BLOCK_BYTES
	});
}
