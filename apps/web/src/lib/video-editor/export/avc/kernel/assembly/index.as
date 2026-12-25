/** The kernel's exports. See `../kernel.ts` for the TypeScript side. */
import { buildBlockTables } from './cabac-decoder';
import { buildEntries } from './cabac-encoder';
import { buildCabacTables } from './cabac-tables';
import { buildIntraTables } from './intra';
import {
	bipredWeights,
	identities,
	identitiesL1,
	parameters,
	references,
	referencesL1,
	sliceTypes,
	slices
} from './layout';
import { buildToneTables } from './tone';
import { buildTransformTables } from './transform';

export { computeColZero } from './layout';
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
export { parseSlice } from './slice-parser';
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
	const list: usize = memory.data(48, 16);
	store<usize>(list, __heap_base);
	store<usize>(list, changetype<usize>(parameters), 4);
	store<usize>(list, slices, 8);
	store<usize>(list, references, 12);
	store<usize>(list, identities, 16);
	store<usize>(list, referencesL1, 20);
	store<usize>(list, identitiesL1, 24);
	store<usize>(list, sliceTypes, 28);
	store<usize>(list, bipredWeights, 32);
	return list;
}
