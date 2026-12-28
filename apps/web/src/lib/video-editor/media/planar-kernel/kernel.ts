/**
 * Loops over the planes of pictures as a WebAssembly module, built from `assembly/` by
 * `bun run --cwd apps/web generate:planar-kernel`. Addresses are byte offsets in the memory the
 * instance was made with. Loads may read up to 32 bytes past the end of a block.
 */
import { PLANAR_KERNEL } from './kernel-binary.ts';

/** A type, not an interface, so that `WebAssembly.Exports` can be narrowed to it. */
export type PlanarKernel = {
	resample(
		source: number,
		sourceStride: number,
		sourceHeight: number,
		target: number,
		targetStride: number,
		width: number,
		height: number,
		columnStarts: number,
		columnWeights: number,
		columnTaps: number,
		rowStarts: number,
		rowWeights: number,
		rowTaps: number,
		scratch: number
	): void;
	/** Half the size each way. `width` and `height` are the target's. */
	halvePlane(
		source: number,
		sourceStride: number,
		target: number,
		targetStride: number,
		width: number,
		height: number
	): void;
	fillPlane(target: number, stride: number, width: number, height: number, value: number): void;
	copyPlane(
		source: number,
		sourceStride: number,
		target: number,
		targetStride: number,
		width: number,
		height: number
	): void;
	/** NV12's chroma into U and V. `width` counts the samples of each. */
	splitPlane(
		source: number,
		sourceStride: number,
		first: number,
		second: number,
		stride: number,
		width: number,
		height: number
	): void;
	/** Clockwise, in quarters. `width` and `height` are the source's. */
	turnPlane(
		source: number,
		sourceStride: number,
		width: number,
		height: number,
		target: number,
		targetStride: number,
		turns: number
	): void;
	/** `alpha` is of 256. `mask` is 0 or a plane of opacities of 255. */
	blendPlane(
		source: number,
		sourceStride: number,
		target: number,
		targetStride: number,
		mask: number,
		maskStride: number,
		width: number,
		height: number,
		alpha: number
	): void;
	/** See PicturePatch: values with 8 fraction bits, already multiplied by their opacity. */
	coverPlane(
		values: number,
		alphas: number,
		target: number,
		targetStride: number,
		width: number,
		height: number
	): void;
	/** `coverPlane` with an explicit source row stride for clipped dirty-region compositing. */
	coverPlaneStrided(
		values: number,
		alphas: number,
		sourceStride: number,
		target: number,
		targetStride: number,
		width: number,
		height: number
	): void;
	/** Compare `cur` and `ref` 4:2:0 planes in 16x16 tiles, updating `ref` on dirty tiles. */
	diffPlanes(
		curY: number,
		curU: number,
		curV: number,
		refY: number,
		refU: number,
		refV: number,
		width: number,
		height: number,
		threshold: number,
		dirty: number
	): number;
	/**
	 * Changes colours in place. `shares` is the address of eight 16-bit values: of luma its own
	 * share, U's, V's and an offset of 64ths; of U its own share and V's; of V its own and U's.
	 * Shares are of 32768 and come on top of the value itself.
	 */
	recolourPlanes(
		luma: number,
		lumaStride: number,
		u: number,
		v: number,
		stride: number,
		width: number,
		height: number,
		shares: number
	): void;
	/**
	 * Fill the table of `applyLook` from RGBA pixels of `steps` cubed colours, for planes with these
	 * luma weights, offset and scales.
	 */
	bakeLattice(
		pixels: number,
		steps: number,
		scratch: number,
		table: number,
		red: number,
		green: number,
		blue: number,
		lumaOffset: number,
		lumaScale: number,
		chromaScale: number
	): void;
	/** Look an even area up in a table. The target may be the source. */
	applyLook(
		table: number,
		sourceLuma: number,
		sourceU: number,
		sourceV: number,
		sourceStride: number,
		sourceChromaStride: number,
		luma: number,
		u: number,
		v: number,
		stride: number,
		chromaStride: number,
		x: number,
		y: number,
		width: number,
		height: number
	): void;
	/** Half the size each way for 16-bit (10/12-bit) YUV planes. `width` and `height` are the target's. */
	halvePlane16(
		source: number,
		sourceStrideBytes: number,
		target: number,
		targetStrideBytes: number,
		width: number,
		height: number
	): void;
	/** Bake a 65x65x65 HDR 3D YUV->YUV table from precomputed 1D EOTF/OOTF/OETF tables. */
	bakeHdrLattice(tables: number, scratch: number, lutOut: number): void;
	/** Apply a baked 65x65x65 HDR 3D table to 10/12-bit 4:2:0 planes, writing BT.709 limited-range I420. */
	applyHdrLook10(
		lut: number,
		srcY: number,
		srcU: number,
		srcV: number,
		srcYStride: number,
		srcUvStride: number,
		dstY: number,
		dstU: number,
		dstV: number,
		dstYStride: number,
		dstUvStride: number,
		width: number,
		height: number,
		shiftDown: number
	): void;
	/** Apply a baked 65x65x65 HDR 3D table to 8-bit 4:2:0 planes, writing BT.709 limited-range I420. */
	applyHdrLook8(
		lut: number,
		srcY: number,
		srcU: number,
		srcV: number,
		srcYStride: number,
		srcUvStride: number,
		dstY: number,
		dstU: number,
		dstV: number,
		dstYStride: number,
		dstUvStride: number,
		width: number,
		height: number
	): void;
	/** Convert limited-range BT.709 I420 planes to opaque sRGB RGBA bytes. */
	bt709I420ToRgba(
		srcY: number,
		srcU: number,
		srcV: number,
		srcYStride: number,
		srcUvStride: number,
		dstRgba: number,
		width: number,
		height: number
	): void;
	/** Opaque RGBA of even size into tight planes. */
	convertPixels(
		source: number,
		sourceStride: number,
		luma: number,
		u: number,
		v: number,
		width: number,
		height: number
	): void;
	/** Bilinear inverse-affine resample (16.16 fixed-point coordinates) for rotated stabilization. */
	resampleAffine(
		source: number,
		sourceStride: number,
		sourceWidth: number,
		sourceHeight: number,
		target: number,
		targetStride: number,
		width: number,
		height: number,
		uOrigin: number,
		vOrigin: number,
		duDx: number,
		dvDx: number,
		duDy: number,
		dvDy: number
	): void;
	/** 3-pass separable box blur over a rectangular or elliptical region of an 8-bit plane. */
	boxBlurRegion(
		plane: number,
		stride: number,
		x0: number,
		y0: number,
		width: number,
		height: number,
		radius: number,
		ellipse: number,
		scratch: number
	): void;
	/** Block-mean mosaic redaction over a rectangular or elliptical region of an 8-bit plane. */
	pixelateRegion(
		plane: number,
		stride: number,
		x0: number,
		y0: number,
		width: number,
		height: number,
		block: number,
		ellipse: number
	): void;
	/** Apply 256-entry RGB channel tables packed as RGBA bytes to RGBA8 pixels in place. */
	applyRgbaLut1d(rgba: number, pixelCount: number, lut: number): void;
	/** Apply a size^3 RGBA8 3D colour cube to RGBA8 pixels in place with SIMD trilinear lookup. */
	applyRgbaLut3d(
		rgba: number,
		pixelCount: number,
		cube: number,
		size: number,
		coords: number
	): void;
	/** Premultiplied-alpha separable tent blur (2 fractional box passes per axis) on RGBA8. */
	blurRgba(
		src: number,
		dst: number,
		width: number,
		height: number,
		radius: number,
		scratch: number
	): void;
	/** 3-pass separable Gaussian-approximation blur of an 8-bit alpha mask tinted to RGBA8. */
	blurAlphaShadow(
		srcAlpha: number,
		dstRgba: number,
		width: number,
		height: number,
		blur: number,
		rgb: number,
		shadowAlpha: number,
		scratch: number
	): void;
	/** Tight non-zero bounding box of an 8-bit alpha plane into 4 i32s at `outRect`. Returns 1 if non-empty. */
	alphaBounds8(
		alpha: number,
		stride: number,
		width: number,
		height: number,
		outRect: number
	): number;
	/** Tight non-zero bounding box of a 16-bit alpha plane into 4 i32s at `outRect`. Returns 1 if non-empty. */
	alphaBounds16(
		alpha: number,
		strideBytes: number,
		width: number,
		height: number,
		outRect: number
	): number;
	/** Convert 8/10/12-bit 4:4:4+alpha active region to 8-bit 4:2:0+alpha with alpha-weighted chroma. */
	convertI444AToI420A(
		srcY: number,
		srcU: number,
		srcV: number,
		srcA: number,
		srcStrideBytes: number,
		dstY: number,
		dstU: number,
		dstV: number,
		dstA: number,
		dstChromaA: number,
		dstYStride: number,
		dstCStride: number,
		width: number,
		height: number,
		bitDepth: number
	): void;
	/** Multiply two 8-bit alpha masks: dst = round(a * b / 255). */
	mulMasks(
		a: number,
		aStride: number,
		b: number,
		bStride: number,
		dst: number,
		dstStride: number,
		width: number,
		height: number
	): void;
	/** Separable premultiplied resample of an 8-bit plane and its 8-bit alpha plane. */
	resamplePremul(
		source: number,
		srcAlpha: number,
		srcStride: number,
		srcHeight: number,
		dstVal: number,
		dstAlpha: number,
		dstStride: number,
		width: number,
		height: number,
		columnStarts: number,
		columnWeights: number,
		columnTaps: number,
		rowStarts: number,
		rowWeights: number,
		rowTaps: number,
		scratch: number
	): void;
};

let compiled: WebAssembly.Module | undefined;

function binary(): Uint8Array<ArrayBuffer> {
	const text = atob(PLANAR_KERNEL);
	const bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
	return bytes;
}

/** Pre-compiles the WebAssembly module once per thread without allocating plane memory. */
export function warmPlanarKernel(): void {
	compiled ??= new WebAssembly.Module(binary());
}

/** Small enough to compile at once, also on a page. Throws where SIMD is missing. */
export function planarKernel(memory: WebAssembly.Memory): PlanarKernel {
	compiled ??= new WebAssembly.Module(binary());
	// SAFETY: the exports are those of assembly/index.as, which the type describes.
	return new WebAssembly.Instance(compiled, { env: { memory } }).exports as PlanarKernel;
}
