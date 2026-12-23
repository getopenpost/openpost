import type { PictureParameters } from '../stream-types.ts';
import { kernelTables } from './kernel.ts';

/** Make a picture parameter set the one the kernel works with. */
export function setParameters(pps: PictureParameters): void {
	const { parameters } = kernelTables();
	parameters[0] = pps.chromaQpOffset;
	parameters[1] = pps.secondChromaQpOffset;
	parameters[2] = pps.constrainedIntraPred ? 1 : 0;
	parameters[3] = pps.transform8x8Mode ? 1 : 0;
}
