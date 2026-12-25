/** The kernel's exports. See `../kernel.ts` for the TypeScript side. */
import { buildBlockTables } from './cabac-decoder';
import { buildEntries } from './cabac-encoder';
import { buildCabacTables } from './cabac-tables';
import { buildIntraTables } from './intra';
import { identities, parameters, references, slices } from './layout';
import { buildToneTables } from './tone';
import { buildTransformTables } from './transform';

export { deblock, deblockLuma, dependencies } from './deblock';
export {
	predictIntra16x16,
	predictIntra4x4,
	predictIntra8x8,
	predictIntraChroma
} from './intra';
export {
	addChromaResidual,
	addLumaResidual,
	addResidual,
	predictInterMacroblock,
	reconstructMacroblock,
	reconstructSamples
} from './reconstruct';
export { skipVector } from './motion-vectors';
export { predictIntraMode } from './neighbours';
export { parseSlice, peekFirstMbIntra } from './slice-parser';
export { writeSlice } from './slice-writer';
export { addDc4x4, addResidual4x4, addResidual8x8, inverseChromaDc, inverseLumaDc } from './transform';
export { predictInter } from './inter';
export { copyMacroblocks, endFilter, fillFrame, redraw, startFilter } from './overlay';
export { expectChanges, requireSamples, startPlan } from './regions';
export { encodeToneSlice, prepareToneOutput, toneMapLuma } from './tone';
export {
	applyColorLut,
	applyRgbMatrix,
	encodeColorSlice,
	measureAffineMismatch,
	scaleAndBlendPlanes
} from './color';

/** Call once. Returns the address of a list of addresses. */
export function start(): usize {
	buildIntraTables();
	buildTransformTables();
	buildCabacTables();
	buildBlockTables();
	buildEntries();
	buildToneTables();
	const list: usize = memory.data(20, 16);
	store<usize>(list, __heap_base);
	store<usize>(list, changetype<usize>(parameters), 4);
	store<usize>(list, slices, 8);
	store<usize>(list, references, 12);
	store<usize>(list, identities, 16);
	return list;
}
