import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPicturePatch, type PicturePatch } from '../../../media/planar-picture';
import { annexBNals, joinNals, nalType } from '../bits.ts';
import type { SplicePicture } from '../gop-splicer.ts';
import { buildAvcC } from '../parameter-sets.ts';
import { createJoinState, StreamJoiner } from '../stream-joiner.ts';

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
	// Test files share modules, so others leave blocks behind. These addresses need an empty memory.
	let fresh: typeof import('./memory.ts');
	beforeEach(async () => {
		vi.resetModules();
		fresh = await import('./memory.ts');
	});

	it('keeps 64-byte alignment and zeroed 32-byte trailing slack', () => {
		const before = fresh.memoryStats().liveBytes;
		const sizes = [1, 17, 32, 33, 64, 100, 4096];
		const blocks: Array<{ addr: number; bytes: number }> = [];
		for (const bytes of sizes) {
			const addr = fresh.allocate(bytes, true);
			expect(addr % 64).toBe(0);
			const span = fresh.blockSize(bytes);
			expect(span).toBeGreaterThanOrEqual(bytes + 32);
			expect(span % 64).toBe(0);
			fresh.heap.fill(0x5a, addr, addr + span);
			blocks.push({ addr, bytes });
		}
		for (const { addr, bytes } of blocks) fresh.release(addr, bytes);
		expect(fresh.memoryStats().liveBytes).toBe(before);

		// Reallocating with zero=false must still zero trailing slack past `bytes`.
		const dirty = fresh.allocate(100, false);
		const dirtySpan = fresh.blockSize(100);
		for (let i = 100; i < dirtySpan; i++) expect(fresh.heap[dirty + i]).toBe(0);
		fresh.release(dirty, 100);

		// Reallocating with zero=true must zero recycled dirty bytes even after top retraction.
		const clean = fresh.allocate(4096, true);
		for (let i = 0; i < fresh.blockSize(4096); i++) expect(fresh.heap[clean + i]).toBe(0);
		fresh.release(clean, 4096);
		expect(fresh.memoryStats().liveBytes).toBe(before);
	});

	it('splits larger free blocks and merges neighbours on release', () => {
		const before = fresh.memoryStats().liveBytes;
		const bigBytes = 16384;
		const big = fresh.allocate(bigBytes, false);
		const guard = fresh.allocate(64, false);
		fresh.release(big, bigBytes);

		const a = fresh.allocate(2048, false);
		const b = fresh.allocate(2048, false);
		const c = fresh.allocate(2048, false);
		expect(a).toBe(big);
		expect(b).toBe(a + fresh.blockSize(2048));
		expect(c).toBe(b + fresh.blockSize(2048));

		// Release outer two then middle: all three merge back with the tail into the original span.
		fresh.release(a, 2048);
		fresh.release(c, 2048);
		fresh.release(b, 2048);

		const reused = fresh.allocate(bigBytes, false);
		expect(reused).toBe(big);

		fresh.release(reused, bigBytes);
		fresh.release(guard, 64);
		expect(fresh.memoryStats().liveBytes).toBe(before);
	});

	it('grows in place at top and into an adjacent free block, and trims back to the free list', () => {
		const before = fresh.memoryStats().liveBytes;

		// 1. Grow in place at top of the heap.
		const atTop = fresh.allocate(1024, false);
		for (let i = 0; i < 1024; i++) fresh.heap[atTop + i] = i & 255;
		const topGrown = fresh.grow(atTop, 1024, 4096, 1024, true);
		expect(topGrown).toBe(atTop);
		for (let i = 0; i < 1024; i++) expect(fresh.heap[topGrown + i]).toBe(i & 255);
		for (let i = 1024; i < fresh.blockSize(4096); i++) expect(fresh.heap[topGrown + i]).toBe(0);

		// 2. Trim in place returns tail and zeroes new trailing slack.
		fresh.heap.fill(0x77, topGrown + 500, topGrown + 4096);
		fresh.trim(topGrown, 4096, 500);
		for (let i = 500; i < fresh.blockSize(500); i++) expect(fresh.heap[topGrown + i]).toBe(0);
		const tailSlot = fresh.allocate(1024, false);
		expect(tailSlot).toBe(topGrown + fresh.blockSize(500));

		// 3. Grow into an adjacent free block below a guard.
		const guard = fresh.allocate(64, false);
		fresh.release(tailSlot, 1024);
		const merged = fresh.grow(topGrown, 500, 1200, 500, false);
		expect(merged).toBe(topGrown);
		for (let i = 0; i < 500; i++) expect(fresh.heap[merged + i]).toBe(i & 255);
		for (let i = 1200; i < fresh.blockSize(1200); i++) expect(fresh.heap[merged + i]).toBe(0);

		// 4. Blocked grow moves and preserves used bytes, releasing the old block.
		const moved = fresh.grow(merged, 1200, 8192, 500, true);
		expect(moved).not.toBe(merged);
		for (let i = 0; i < 500; i++) expect(fresh.heap[moved + i]).toBe(i & 255);
		for (let i = 500; i < fresh.blockSize(8192); i++) expect(fresh.heap[moved + i]).toBe(0);

		fresh.release(moved, 8192);
		fresh.release(guard, 64);
		expect(fresh.memoryStats().liveBytes).toBe(before);
	});
});

describe('memory reuse across splicers', () => {
	// With blocks of other test files in it, the memory can still grow after the first cycle.
	let GopSplicer: typeof import('../gop-splicer.ts').GopSplicer;
	let ToneTranscoder: typeof import('../tone-transcoder.ts').ToneTranscoder;
	let memory: typeof import('./memory.ts').memory;
	let memoryStats: typeof import('./memory.ts').memoryStats;
	beforeEach(async () => {
		vi.resetModules();
		({ memory, memoryStats } = await import('./memory.ts'));
		({ GopSplicer } = await import('../gop-splicer.ts'));
		({ ToneTranscoder } = await import('../tone-transcoder.ts'));
	});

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
		for (let i = 0; i < 60; i++) {
			const w = 16 + (((i * 14 + 6) % 118) & ~1);
			const h = 16 + (((i * 10 + 4) % 46) & ~1);
			runGroup(w, h);
		}
		const settledHeap = memory.buffer.byteLength;
		for (let i = 60; i < 160; i++) {
			const w = 16 + (((i * 14 + 6) % 118) & ~1);
			const h = 16 + (((i * 10 + 4) % 46) & ~1);
			runGroup(w, h);
		}
		expect(memory.buffer.byteLength).toBe(settledHeap);
		splicer.release();
	});
});
