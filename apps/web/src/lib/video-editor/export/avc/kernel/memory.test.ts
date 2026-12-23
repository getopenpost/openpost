import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPicturePatch, type PicturePatch } from '../../../media/planar-picture';
import { annexBNals, joinNals, nalType } from '../bits.ts';
import { GopSplicer, type SplicePicture } from '../gop-splicer.ts';
import { buildAvcC } from '../parameter-sets.ts';
import { createJoinState, StreamJoiner } from '../stream-joiner.ts';
import { ToneTranscoder } from '../tone-transcoder.ts';
import { allocate, blockSize, grow, heap, memory, memoryStats, release, trim } from './memory.ts';

function loadFixture(name: string) {
	const url = new URL(`../../fixtures/avc-${name}.264`, import.meta.url);
	const nals = [...annexBNals(new Uint8Array(readFileSync(url)))];
	const packets: Uint8Array[][] = [];
	for (const nal of nals) {
		if (nalType(nal) !== 1 && nalType(nal) !== 5) continue;
		if ((nal[1] & 0x80) !== 0) packets.push([]);
		packets.at(-1)?.push(nal);
	}
	const description = buildAvcC(
		nals.filter((nal) => nalType(nal) === 7)[0]!,
		nals.filter((nal) => nalType(nal) === 8).slice(0, 1)
	);
	const joiner = new StreamJoiner([description]);
	const groups: Uint8Array[][] = [];
	for (const packet of packets) {
		if (nalType(packet[0]!) === 5) groups.push([]);
		groups.at(-1)?.push(joinNals(packet));
	}
	return { joiner, groups };
}

function solidPatch(x: number, y: number, width: number, height: number): PicturePatch {
	const pixels = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < pixels.length; i += 4) {
		pixels[i] = 240;
		pixels[i + 1] = 200;
		pixels[i + 2] = 40;
		pixels[i + 3] = 255;
	}
	const patch = createPicturePatch(pixels, { x, y, width, height });
	if (!patch) throw new Error('The patch does not show.');
	return patch;
}

const INVERTED = {
	cb: 51,
	cr: 98,
	luma: Uint8Array.from({ length: 256 }, (_, value) => Math.min(235, Math.max(16, 251 - value)))
};

describe('kernel allocator', () => {
	it('keeps 64-byte alignment and zeroed 32-byte trailing slack', () => {
		const before = memoryStats().liveBytes;
		const sizes = [1, 17, 32, 33, 64, 100, 4096];
		const blocks: Array<{ addr: number; bytes: number }> = [];
		for (const bytes of sizes) {
			const addr = allocate(bytes, true);
			expect(addr % 64).toBe(0);
			const span = blockSize(bytes);
			expect(span).toBeGreaterThanOrEqual(bytes + 32);
			expect(span % 64).toBe(0);
			heap.fill(0x5a, addr, addr + span);
			blocks.push({ addr, bytes });
		}
		for (const { addr, bytes } of blocks) release(addr, bytes);
		expect(memoryStats().liveBytes).toBe(before);

		// Reallocating with zero=false must still zero trailing slack past `bytes`.
		const dirty = allocate(100, false);
		const dirtySpan = blockSize(100);
		for (let i = 100; i < dirtySpan; i++) expect(heap[dirty + i]).toBe(0);
		release(dirty, 100);

		// Reallocating with zero=true must zero recycled dirty bytes even after top retraction.
		const clean = allocate(4096, true);
		for (let i = 0; i < blockSize(4096); i++) expect(heap[clean + i]).toBe(0);
		release(clean, 4096);
		expect(memoryStats().liveBytes).toBe(before);
	});

	it('splits larger free blocks and merges neighbours on release', () => {
		const before = memoryStats().liveBytes;
		const bigBytes = 16384;
		const big = allocate(bigBytes, false);
		const guard = allocate(64, false);
		release(big, bigBytes);

		const a = allocate(2048, false);
		const b = allocate(2048, false);
		const c = allocate(2048, false);
		expect(a).toBe(big);
		expect(b).toBe(a + blockSize(2048));
		expect(c).toBe(b + blockSize(2048));

		// Release outer two then middle: all three merge back with the tail into the original span.
		release(a, 2048);
		release(c, 2048);
		release(b, 2048);

		const reused = allocate(bigBytes, false);
		expect(reused).toBe(big);

		release(reused, bigBytes);
		release(guard, 64);
		expect(memoryStats().liveBytes).toBe(before);
	});

	it('grows in place at top and into an adjacent free block, and trims back to the free list', () => {
		const before = memoryStats().liveBytes;

		// 1. Grow in place at top of heap.
		const atTop = allocate(1024, false);
		for (let i = 0; i < 1024; i++) heap[atTop + i] = i & 255;
		const topGrown = grow(atTop, 1024, 4096, 1024, true);
		expect(topGrown).toBe(atTop);
		for (let i = 0; i < 1024; i++) expect(heap[topGrown + i]).toBe(i & 255);
		for (let i = 1024; i < blockSize(4096); i++) expect(heap[topGrown + i]).toBe(0);

		// 2. Trim in place returns tail and zeroes new trailing slack.
		heap.fill(0x77, topGrown + 500, topGrown + 4096);
		trim(topGrown, 4096, 500);
		for (let i = 500; i < blockSize(500); i++) expect(heap[topGrown + i]).toBe(0);
		const tailSlot = allocate(1024, false);
		expect(tailSlot).toBe(topGrown + blockSize(500));

		// 3. Grow into an adjacent free block below a guard.
		const guard = allocate(64, false);
		release(tailSlot, 1024);
		const merged = grow(topGrown, 500, 1200, 500, false);
		expect(merged).toBe(topGrown);
		for (let i = 0; i < 500; i++) expect(heap[merged + i]).toBe(i & 255);
		for (let i = 1200; i < blockSize(1200); i++) expect(heap[merged + i]).toBe(0);

		// 4. Blocked grow moves and preserves used bytes, releasing the old block.
		const moved = grow(merged, 1200, 8192, 500, true);
		expect(moved).not.toBe(merged);
		for (let i = 0; i < 500; i++) expect(heap[moved + i]).toBe(i & 255);
		for (let i = 500; i < blockSize(8192); i++) expect(heap[moved + i]).toBe(0);

		release(moved, 8192);
		release(guard, 64);
		expect(memoryStats().liveBytes).toBe(before);
	});
});

describe('memory reuse across splicers', () => {
	it('stays flat when alternating GopSplicer and ToneTranscoder over many groups', () => {
		const wide = loadFixture('wide');
		const high = loadFixture('reconstruct-high');
		const patch = solidPatch(32, 16, 48, 32);

		const runCycle = () => {
			const gop = new GopSplicer(wide.joiner, 0);
			const gopState = createJoinState();
			for (const group of wide.groups) {
				const pics: SplicePicture[] = group.map((packet) => ({
					packet,
					grayscale: false,
					patches: [patch]
				}));
				expect(gop.splice(pics, gopState)).toHaveLength(group.length);
			}
			gop.release();

			const tone = new ToneTranscoder(high.joiner, 0, INVERTED);
			const toneState = createJoinState();
			for (const group of high.groups) {
				const pics = group.map((packet) => ({ packet, patches: [patch] }));
				expect(tone.splice(pics, toneState)).toHaveLength(group.length);
			}
			tone.release();
		};

		// Warm up once, then verify memory and live bytes stay completely flat over 8 more cycles.
		runCycle();
		const afterWarmupHeap = memory.buffer.byteLength;
		const afterWarmupLive = memoryStats().liveBytes;
		for (let cycle = 0; cycle < 8; cycle++) runCycle();
		expect(memory.buffer.byteLength).toBe(afterWarmupHeap);
		expect(memoryStats().liveBytes).toBe(afterWarmupLive);
	});

	it('stays flat when every group has a caption of a different size', () => {
		const { joiner, groups } = loadFixture('wide');
		const group = groups[0]!;
		const splicer = new GopSplicer(joiner, 0);
		const state = createJoinState();

		const runGroup = (w: number, h: number) => {
			const patch = solidPatch(16, 16, w, h);
			const pics: SplicePicture[] = group.map((packet) => ({
				packet,
				grayscale: false,
				patches: [patch]
			}));
			expect(splicer.splice(pics, state)).toHaveLength(group.length);
		};

		// Warm up across a full size range, then verify 100 more varying captions add zero bytes.
		for (let i = 0; i < 20; i++) {
			const w = 16 + (((i * 14 + 6) % 118) & ~1);
			const h = 16 + (((i * 10 + 4) % 46) & ~1);
			runGroup(w, h);
		}
		const settledHeap = memory.buffer.byteLength;
		for (let i = 20; i < 120; i++) {
			const w = 16 + (((i * 14 + 6) % 118) & ~1);
			const h = 16 + (((i * 10 + 4) % 46) & ~1);
			runGroup(w, h);
		}
		expect(memory.buffer.byteLength).toBe(settledHeap);
		splicer.release();
	});
});
