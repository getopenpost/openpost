import {
	applyColorEffectsToPixels,
	areChannelOnlyColorEffects
} from '#lib/editor-color-grade/cpu-renderer.ts';
import { editorColorGradeAdjustmentsToEffects } from '#lib/editor-color-grade/image-grade.ts';
import type { EditorColorGrade } from '#lib/editor-color-grade/model.ts';
import { planarKernel, type PlanarKernel } from '#lib/video-editor/media/planar-kernel/kernel.ts';
import { KernelMemory } from '#lib/video-editor/media/planar-kernel/kernel-memory.ts';

/** 33^3 uniform RGB cube keeps every colour effect within 3/255 of the exact grade. */
const LUT_3D_SIZE = 33;
/** Cap live WASM scratch memory (~64 MB peak for blur) and fall back above 4 MP. */
const MAX_LIVE_PIXELS = 4_194_304;

let baseRamp: Uint8ClampedArray | null = null;
let baseCube: Uint8ClampedArray | null = null;
let lut3dCoords: Uint8Array | null = null;

function identityRamp(): Uint8ClampedArray {
	if (!baseRamp) {
		const data = new Uint8ClampedArray(256 * 4);
		for (let value = 0; value < 256; value++) {
			const at = value * 4;
			data[at] = value;
			data[at + 1] = value;
			data[at + 2] = value;
			data[at + 3] = 255;
		}
		baseRamp = data;
	}
	return baseRamp;
}

function identityCube(): Uint8ClampedArray {
	if (!baseCube) {
		const data = new Uint8ClampedArray(LUT_3D_SIZE * LUT_3D_SIZE * LUT_3D_SIZE * 4);
		const last = LUT_3D_SIZE - 1;
		let at = 0;
		for (let b = 0; b < LUT_3D_SIZE; b++) {
			const bv = Math.round((b * 255) / last);
			for (let g = 0; g < LUT_3D_SIZE; g++) {
				const gv = Math.round((g * 255) / last);
				for (let r = 0; r < LUT_3D_SIZE; r++) {
					data[at++] = Math.round((r * 255) / last);
					data[at++] = gv;
					data[at++] = bv;
					data[at++] = 255;
				}
			}
		}
		baseCube = data;
	}
	return baseCube;
}

function cubeCoords(): Uint8Array {
	if (!lut3dCoords) {
		const coords = new Uint8Array(256 * 2);
		const last = LUT_3D_SIZE - 1;
		for (let value = 0; value < 256; value++) {
			const scaled = (value * last) / 255;
			const idx = Math.min(LUT_3D_SIZE - 2, Math.floor(scaled));
			coords[value * 2] = idx;
			coords[value * 2 + 1] = Math.round((scaled - idx) * 16);
		}
		lut3dCoords = coords;
	}
	return lut3dCoords;
}

interface CachedLut {
	key: string;
	kind: '1d' | '3d';
	address: number;
}

/**
 * Runs live RGBA colour grading, blur and drop-shadow blur in WebAssembly SIMD without touching
 * WebGL or copying back from the graphics card.
 *
 * All memory is released on `release()` (page switch) and `dispose()`.
 */
export class LivePixelKernel {
	private memory: KernelMemory | null = null;
	private kernel: PlanarKernel | null = null;
	private coordsAddress = 0;
	private cachedLut: CachedLut | null = null;
	private unavailable = false;

	/** Drops the WASM heap and cached tables so page switches do not accumulate memory. */
	release(): void {
		this.memory = null;
		this.kernel = null;
		this.coordsAddress = 0;
		this.cachedLut = null;
	}

	dispose(): void {
		this.release();
	}

	/**
	 * Grades and/or blurs `source` RGBA8 bytes into `target` RGBA8 bytes.
	 * Returns false when WebAssembly SIMD is unavailable or the image exceeds the live pixel cap.
	 */
	processRgba(
		source: Uint8ClampedArray,
		target: Uint8ClampedArray,
		width: number,
		height: number,
		grade: EditorColorGrade | null,
		blurRadius: number
	): boolean {
		const count = width * height;
		if (count <= 0 || count > MAX_LIVE_PIXELS) return false;
		const engine = this.ensure();
		if (!engine) return false;
		const { memory, kernel } = engine;
		const byteLength = count * 4;
		if (source.byteLength < byteLength || target.byteLength < byteLength) return false;

		const effects = grade ? editorColorGradeAdjustmentsToEffects(grade) : [];
		const lut = effects.length > 0 ? this.lutFor(effects, engine) : null;
		const pxAddr = memory.take(byteLength);
		const needsBlur = blurRadius > 0.05 && width > 1 && height > 1;
		const scratchAddr = needsBlur ? memory.take(count * 16 + width * 16 + 64) : 0;
		try {
			memory.bytes.set(source.subarray(0, byteLength), pxAddr);
			if (lut) {
				if (lut.kind === '1d') kernel.applyRgbaLut1d(pxAddr, count, lut.address);
				else kernel.applyRgbaLut3d(pxAddr, count, lut.address, LUT_3D_SIZE, this.coordsAddress);
			}
			if (needsBlur) kernel.blurRgba(pxAddr, pxAddr, width, height, blurRadius, scratchAddr);
			target.set(memory.bytes.subarray(pxAddr, pxAddr + byteLength));
			return true;
		} finally {
			if (scratchAddr) memory.give(scratchAddr);
			memory.give(pxAddr);
		}
	}

	/**
	 * Blurs an 8-bit alpha silhouette and tints it with `rgb` (`0x00BBGGRR`) and `shadowAlpha`
	 * (`[0, 1]`), matching Canvas2D `shadowBlur = blur`.
	 */
	blurAlphaShadow(
		alphaMask: Uint8Array,
		target: Uint8ClampedArray,
		width: number,
		height: number,
		blur: number,
		rgb: number,
		shadowAlpha: number
	): boolean {
		const count = width * height;
		if (count <= 0 || count > MAX_LIVE_PIXELS) return false;
		const engine = this.ensure();
		if (!engine) return false;
		const { memory, kernel } = engine;
		if (alphaMask.byteLength < count || target.byteLength < count * 4) return false;

		const srcAddr = memory.take(count);
		const dstAddr = memory.take(count * 4);
		const scratchAddr = memory.take(count * 4 + width * 4 + 64);
		try {
			memory.bytes.set(alphaMask.subarray(0, count), srcAddr);
			kernel.blurAlphaShadow(srcAddr, dstAddr, width, height, blur, rgb, shadowAlpha, scratchAddr);
			target.set(memory.bytes.subarray(dstAddr, dstAddr + count * 4));
			return true;
		} finally {
			memory.give(scratchAddr);
			memory.give(dstAddr);
			memory.give(srcAddr);
		}
	}

	private ensure(): { memory: KernelMemory; kernel: PlanarKernel } | null {
		if (this.unavailable) return null;
		if (this.memory && this.kernel) return { memory: this.memory, kernel: this.kernel };
		try {
			const memory = new KernelMemory();
			const kernel = planarKernel(memory.memory);
			const coordsAddress = memory.take(512);
			memory.bytes.set(cubeCoords(), coordsAddress);
			this.memory = memory;
			this.kernel = kernel;
			this.coordsAddress = coordsAddress;
			return { memory, kernel };
		} catch {
			this.unavailable = true;
			return null;
		}
	}

	private lutFor(
		effects: ReturnType<typeof editorColorGradeAdjustmentsToEffects>,
		{ memory }: { memory: KernelMemory }
	): CachedLut {
		const key = JSON.stringify(effects);
		if (this.cachedLut?.key === key) return this.cachedLut;
		if (this.cachedLut) {
			memory.give(this.cachedLut.address);
			this.cachedLut = null;
		}
		if (areChannelOnlyColorEffects(effects)) {
			const ramp = identityRamp().slice();
			applyColorEffectsToPixels(ramp, effects);
			const address = memory.take(ramp.byteLength);
			memory.bytes.set(ramp, address);
			return (this.cachedLut = { key, kind: '1d', address });
		}
		const cube = identityCube().slice();
		applyColorEffectsToPixels(cube, effects);
		const address = memory.take(cube.byteLength);
		memory.bytes.set(cube, address);
		return (this.cachedLut = { key, kind: '3d', address });
	}
}
