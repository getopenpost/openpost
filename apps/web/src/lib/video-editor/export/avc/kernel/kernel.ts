/**
 * The hot loops of the H.264 code as a WebAssembly module, built from `assembly/` by
 * `bun run --cwd apps/web generate:avc-kernel`. Addresses are byte offsets in `memory`.
 */
import { AVC_KERNEL } from './kernel-binary.ts';
import { memory, wordsAt } from './memory.ts';

/** A type, not an interface, so that `WebAssembly.Exports` can be narrowed to it. */
export type AvcKernel = {
	start(): number;
	/** The macroblock after the slice's last one, or minus a failure code. */
	parseSlice(
		picture: number,
		rbsp: number,
		length: number,
		start: number,
		first: number,
		sliceType: number,
		cabacInitIdc: number,
		sliceQp: number,
		numRefIdx: number,
		sliceIndex: number,
		scratch: number,
		checkpoints: number,
		named: number,
		replay: number,
		keepLevels: number,
		numRefIdxL1: number,
		colZeroPtr: number
	): number;
	/** The size of the slice in bytes, or minus a failure code minus 16 times its macroblock. */
	writeSlice(
		picture: number,
		output: number,
		outputEnd: number,
		first: number,
		end: number,
		sliceIndex: number,
		sliceType: number,
		cabacInitIdc: number,
		sliceQp: number,
		numRefIdx: number,
		scratch: number,
		source: number,
		start: number,
		checkpoints: number,
		entry: number,
		replay: number,
		changed: number,
		numRefIdxL1: number
	): number;
	computeColZero(picture: number, out: number): void;
	predictIntraMode(picture: number, mb: number, flags: number, ras: number): number;
	skipVector(picture: number, mb: number, flags: number): number;
	deblock(
		picture: number,
		planes: number,
		scratch: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		only: number
	): void;
	dependencies(picture: number, scratch: number, blocks: number): void;
	reconstructSamples(picture: number, out: number, only: number): void;
	reconstructMacroblock(picture: number, mb: number, lists: number, out: number): void;
	predictInterMacroblock(
		picture: number,
		mb: number,
		lists: number,
		out: number,
		outX: number,
		outY: number
	): void;
	predictInter(
		reference: number,
		x: number,
		y: number,
		width: number,
		height: number,
		mvx: number,
		mvy: number,
		out: number,
		outX: number,
		outY: number
	): void;
	addResidual(picture: number, mb: number, out: number, mbX: number, mbY: number): void;
	addLumaResidual(picture: number, mb: number, at: number, stride: number): void;
	addChromaResidual(picture: number, mb: number, plane: number, at: number, stride: number): void;
	predictIntra4x4: PredictIntra;
	predictIntra8x8: PredictIntra;
	predictIntra16x16: PredictIntra;
	predictIntraChroma: PredictIntra;
	addDc4x4(dc: number, at: number, stride: number): void;
	addResidual4x4(
		levels: number,
		count: number,
		first: number,
		dc: number,
		qp: number,
		at: number,
		stride: number
	): void;
	addResidual8x8(levels: number, count: number, qp: number, at: number, stride: number): void;
	inverseLumaDc(levels: number, qp: number, out: number): void;
	inverseChromaDc(levels: number, qp: number, out: number): void;
	copyMacroblocks(from: number, to: number, only: number): void;
	fillFrame(frame: number): void;
	/** These three return 1 when source samples are missing, else 0. */
	redraw(picture: number, job: number, frame: number): number;
	startFilter(
		picture: number,
		job: number,
		frame: number,
		expected: number,
		scratch: number
	): number;
	endFilter(picture: number, job: number, frame: number): number;
	startPlan(picture: number, plan: number, margin: number): void;
	expectChanges(picture: number, plan: number, lists: number, listsL1: number): void;
	requireSamples(
		picture: number,
		plan: number,
		lists: number,
		blocks: number,
		scratch: number,
		listsL1: number
	): void;
	toneMapLuma(src: number, dstY: number, cb: number, cr: number, paddedLuma: number): void;
	prepareToneOutput(src: number, out: number): void;
	deblockLuma(picture: number, planes: number, scratch: number, clearMask: number): void;
	encodeToneSlice(
		src: number,
		out: number,
		target: number,
		planes: number,
		matched: number,
		lists: number,
		firstMb: number,
		endMb: number,
		sliceQp: number,
		rcAdj: number,
		coverMask: number,
		chromaMask: number
	): number;
	applyColorLut(src: number, dst: number, lutY: number, lutUV: number): void;
	applyRgbMatrix(src: number, dst: number, params: number): void;
	scaleAndBlendPlanes(
		outA: number,
		inB: number,
		dst: number,
		scaleAQ16: number,
		scaleBQ16: number,
		alphaAQ8: number,
		visW: number,
		visH: number
	): void;
	encodeColorSlice(
		src: number,
		out: number,
		target: number,
		planes: number,
		firstMb: number,
		endMb: number,
		sliceQp: number,
		rcAdj: number,
		coverMask: number,
		forceIntra: number,
		qpBias: number
	): number;
};

type PredictIntra = (
	src: number,
	srcStride: number,
	dst: number,
	dstStride: number,
	mode: number,
	avail: number
) => void;

/** Addresses of the kernel's parameter tables; see assembly/layout.as. */
export interface KernelTables {
	parameters: Int32Array;
	slices: Int32Array;
	references: Int32Array;
	identities: Uint8Array;
	referencesL1: Int32Array;
	identitiesL1: Uint8Array;
	sliceTypes: Uint8Array;
	bipredWeights: Int16Array;
	/** Start of `references`. */
	lists: number;
}

let loaded: AvcKernel | undefined;
let loadedTables: KernelTables | undefined;
/** The picture being parsed. */
let growing: { growCoefs(): void } | undefined;
const imports: WebAssembly.Imports = { env: { memory, growCoefs: () => growing!.growCoefs() } };

/** Name the picture whose levels grow when the parser runs out of room. */
export function setGrowth(picture: { growCoefs(): void }): void {
	growing = picture;
}

function binary(): Uint8Array<ArrayBuffer> {
	const text = atob(AVC_KERNEL);
	const bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
	return bytes;
}

function begin(instance: WebAssembly.Instance): AvcKernel {
	// SAFETY: the exports are those of assembly/index.as, which the interface describes.
	const exports = instance.exports as AvcKernel;
	const [
		,
		parameters,
		slices,
		references,
		identities,
		referencesL1,
		identitiesL1,
		sliceTypes,
		bipredWeights
	] = wordsAt(exports.start(), 9);
	loadedTables = {
		parameters: wordsAt(parameters!, 4),
		slices: wordsAt(slices!, 256 * 4),
		references: wordsAt(references!, 256 * 32),
		identities: new Uint8Array(memory.buffer, identities!, 256 * 32),
		referencesL1: wordsAt(referencesL1!, 256 * 32),
		identitiesL1: new Uint8Array(memory.buffer, identitiesL1!, 256 * 32),
		sliceTypes: new Uint8Array(memory.buffer, sliceTypes!, 256),
		bipredWeights: new Int16Array(memory.buffer, bipredWeights!, 256 * 16 * 16),
		lists: references!
	};
	loaded = exports;
	return exports;
}

/** Call once before other H.264 code runs on a page. Workers and Node may leave it out. */
export async function loadAvcKernel(): Promise<void> {
	if (loaded) return;
	const { instance } = await WebAssembly.instantiate(binary(), imports);
	if (!loaded) begin(instance);
}

export function kernel(): AvcKernel {
	return loaded ?? begin(new WebAssembly.Instance(new WebAssembly.Module(binary()), imports));
}

export function kernelTables(): KernelTables {
	kernel();
	return loadedTables!;
}
