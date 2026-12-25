/**
 * The memory that TypeScript and the WebAssembly kernel both work in.
 *
 * It is shared memory, although only one thread uses it, because growing shared memory leaves
 * existing views valid. Growing ordinary memory detaches every one of them.
 *
 * Nothing here is garbage collected. Keep pictures and planes for reuse, or release them.
 * Freed ranges are merged in a sorted free list and split on reuse, and the last block grows
 * in place so resizing buffers does not leave stranded holes behind.
 */
const PAGE = 1 << 16;
/** The kernel's own data. `scripts/generate-avc-kernel.mjs` checks that it fits. */
const STATIC_PAGES = 5;
const STATIC_BYTES = STATIC_PAGES * PAGE;
const MAX_PAGES = 1 << 16;
const ALIGNMENT = 64;
/** Vector loads may read this far past the end of a block. */
const SLACK = 32;

export const memory = new WebAssembly.Memory({
	initial: STATIC_PAGES,
	maximum: MAX_PAGES,
	shared: true
});

/** Every buffer object the memory has had. They all show the same bytes. */
const buffers = new WeakSet<ArrayBufferLike>([memory.buffer]);
/** All of the memory. */
export let heap = new Uint8Array(memory.buffer);

interface FreeBlock {
	start: number;
	size: number;
}

/** High-water mark of allocated blocks (always >= STATIC_BYTES). */
let top = STATIC_BYTES;
/** Highest byte ever written/allocated, so freshly grown pages above it need no zero-fill. */
let everUsedTop = STATIC_BYTES;
/** Non-overlapping, coalesced free blocks below `top`, sorted by `start`. */
const free: FreeBlock[] = [];

/** Allocated size of a block with alignment and trailing SIMD slack. */
export const blockSize = (bytes: number): number =>
	Math.ceil((Math.max(0, bytes) + SLACK) / ALIGNMENT) * ALIGNMENT;

function ensureCapacity(neededTop: number): void {
	const missing = neededTop - heap.length;
	if (missing <= 0) return;
	memory.grow(Math.ceil(missing / PAGE));
	heap = new Uint8Array(memory.buffer);
	buffers.add(memory.buffer);
}

function findInsertIndex(start: number): number {
	let lo = 0;
	let hi = free.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (free[mid]!.start < start) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function releaseRange(start: number, size: number): void {
	if (size <= 0) return;
	const index = findInsertIndex(start);
	const prev = index > 0 ? free[index - 1]! : null;
	const next = index < free.length ? free[index]! : null;
	const mergePrev = prev !== null && prev.start + prev.size === start;
	const mergeNext = next !== null && start + size === next.start;
	if (mergePrev && mergeNext) {
		prev.size += size + next.size;
		free.splice(index, 1);
	} else if (mergePrev) {
		prev.size += size;
	} else if (mergeNext) {
		next.start = start;
		next.size += size;
	} else {
		free.splice(index, 0, { start, size });
	}
	const last = free.at(-1);
	if (last && last.start + last.size === top) {
		top = last.start;
		free.pop();
	}
}

/** Reserve memory (zeroed by default) and return its address. */
export function allocate(bytes: number, zero = true): number {
	const size = blockSize(bytes);
	let bestIdx = -1;
	let bestSize = Infinity;
	for (let i = 0; i < free.length; i++) {
		const block = free[i]!;
		if (block.size >= size && block.size < bestSize) {
			bestIdx = i;
			bestSize = block.size;
			if (bestSize === size) break;
		}
	}
	if (bestIdx >= 0) {
		const block = free[bestIdx]!;
		const address = block.start;
		if (block.size === size) free.splice(bestIdx, 1);
		else {
			block.start += size;
			block.size -= size;
		}
		if (zero) heap.fill(0, address, address + size);
		else heap.fill(0, address + bytes, address + size);
		return address;
	}
	const address = top;
	const nextTop = address + size;
	ensureCapacity(nextTop);
	if (zero) {
		const dirtyEnd = Math.min(nextTop, everUsedTop);
		if (dirtyEnd > address) heap.fill(0, address, dirtyEnd);
	} else if (address + bytes < everUsedTop) {
		heap.fill(0, address + bytes, Math.min(nextTop, everUsedTop));
	}
	top = nextTop;
	if (nextTop > everUsedTop) everUsedTop = nextTop;
	return address;
}

/**
 * Grow a block from `oldBytes` to `newBytes`, preserving the first `usedBytes`. Extends in place
 * when the block is at the top of the heap or followed by enough free space.
 */
export function grow(
	address: number,
	oldBytes: number,
	newBytes: number,
	usedBytes = oldBytes,
	zero = true
): number {
	const oldSize = blockSize(oldBytes);
	const newSize = blockSize(newBytes);
	const copyLen = Math.min(usedBytes, oldBytes, newBytes);
	if (newSize <= oldSize) {
		if (zero && copyLen < newSize) heap.fill(0, address + copyLen, address + newSize);
		return address;
	}
	const end = address + oldSize;
	const extra = newSize - oldSize;
	if (end === top) {
		const nextTop = top + extra;
		ensureCapacity(nextTop);
		if (zero) {
			const clearFrom = address + copyLen;
			const dirtyEnd = Math.min(nextTop, everUsedTop);
			if (dirtyEnd > clearFrom) heap.fill(0, clearFrom, dirtyEnd);
		} else if (address + newBytes < everUsedTop) {
			heap.fill(0, address + newBytes, Math.min(nextTop, everUsedTop));
		}
		top = nextTop;
		if (nextTop > everUsedTop) everUsedTop = nextTop;
		return address;
	}
	const index = findInsertIndex(end);
	const next = index < free.length ? free[index]! : null;
	if (next !== null && next.start === end && next.size >= extra) {
		if (next.size === extra) free.splice(index, 1);
		else {
			next.start += extra;
			next.size -= extra;
		}
		if (zero) heap.fill(0, address + copyLen, end + extra);
		else heap.fill(0, address + newBytes, address + newSize);
		return address;
	}
	const moved = allocate(newBytes, false);
	if (copyLen > 0) heap.copyWithin(moved, address, address + copyLen);
	if (zero && copyLen < newSize) heap.fill(0, moved + copyLen, moved + newSize);
	releaseRange(address, oldSize);
	return moved;
}

/** Shrink a block in place from `oldBytes` to `newBytes`, returning the aligned tail for reuse. */
export function trim(address: number, oldBytes: number, newBytes: number): void {
	const oldSize = blockSize(oldBytes);
	const newSize = blockSize(newBytes);
	if (newBytes < oldBytes) heap.fill(0, address + newBytes, address + newSize);
	if (newSize >= oldSize) return;
	releaseRange(address + newSize, oldSize - newSize);
}

/** Give back memory from `allocate`. No view of it may be used afterwards. */
export function release(address: number, bytes: number): void {
	releaseRange(address, blockSize(bytes));
}

/** Kernel memory accounting for tests and benchmarks. */
export interface MemoryStats {
	heapBytes: number;
	topBytes: number;
	liveBytes: number;
	freeBytes: number;
	freeBlocks: number;
}

export function memoryStats(): MemoryStats {
	let listedFree = 0;
	for (const block of free) listedFree += block.size;
	const heapBytes = heap.length;
	const liveBytes = top - STATIC_BYTES - listedFree;
	const freeBytes = listedFree + (heapBytes - top);
	return { heapBytes, topBytes: top, liveBytes, freeBytes, freeBlocks: free.length };
}

/** Whether the kernel can reach an array's samples directly. */
export function isShared(array: ArrayBufferView): boolean {
	return buffers.has(array.buffer);
}

export const bytesAt = (address: number, length: number): Uint8Array =>
	new Uint8Array(memory.buffer, address, length);
export const signedBytesAt = (address: number, length: number): Int8Array =>
	new Int8Array(memory.buffer, address, length);
export const shortsAt = (address: number, length: number): Int16Array =>
	new Int16Array(memory.buffer, address, length);
export const wordsAt = (address: number, length: number): Int32Array =>
	new Int32Array(memory.buffer, address, length);

const scratch = new Map<string, { address: number; bytes: number }>();
let scratchBytes = 0;

/** A block under a name, reused between calls and replaced when a larger one is needed. */
export function scratchBlock(name: string, bytes: number): number {
	const current = scratch.get(name);
	if (current && current.bytes >= bytes) return current.address;
	const address = current
		? grow(current.address, current.bytes, bytes, 0, true)
		: allocate(bytes, true);
	if (current) scratchBytes -= blockSize(current.bytes);
	scratchBytes += blockSize(bytes);
	scratch.set(name, { address, bytes });
	return address;
}

/** Drop cached scratch blocks once nothing else is live so `top` retracts without pinned islands. */
export function releaseScratchIfIdle(): void {
	if (scratch.size === 0) return;
	let listedFree = 0;
	for (const block of free) listedFree += block.size;
	if (top - STATIC_BYTES - listedFree !== scratchBytes) return;
	for (const { address, bytes } of scratch.values()) releaseRange(address, blockSize(bytes));
	scratch.clear();
	scratchBytes = 0;
}

/** The address of an element of a byte array that lives in this memory. */
export function addressOf(array: Uint8Array, index: number): number {
	if (!isShared(array)) throw new Error('The samples must be in planes from createPlanes');
	return array.byteOffset + index;
}
