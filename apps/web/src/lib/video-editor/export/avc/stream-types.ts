/** Parameter sets and slice headers of the supported H.264 streams. */

export interface SequenceParameters {
	id: number;
	profileIdc: number;
	/** The byte between profile_idc and level_idc. */
	constraintFlags: number;
	levelIdc: number;
	log2MaxFrameNum: number;
	pocType: number;
	/** Type 0. */
	log2MaxPocLsb: number;
	/** Type 1. */
	deltaPicOrderAlwaysZero: boolean;
	maxRefFrames: number;
	gapsInFrameNumAllowed: boolean;
	mbWidth: number;
	mbHeight: number;
	direct8x8Inference: boolean;
	/** In luma samples, already multiplied by the crop unit. */
	crop: { left: number; right: number; top: number; bottom: number };
	/** Colour description from the VUI; undefined parts were not coded. */
	colour?: { fullRange: boolean; primaries: number; transfer: number; matrix: number };
	/** Frames the stream may reorder; undefined when the VUI does not say. */
	maxReorderFrames?: number;
}

export interface PictureParameters {
	id: number;
	spsId: number;
	cabac: boolean;
	/** bottom_field_pic_order_in_frame_present_flag. */
	picOrderPresent: boolean;
	numRefIdxDefault: number;
	weightedPred: boolean;
	weightedBipredIdc: number;
	initQp: number;
	chromaQpOffset: number;
	secondChromaQpOffset: number;
	deblockingControl: boolean;
	constrainedIntraPred: boolean;
	redundantPicCnt: boolean;
	transform8x8Mode: boolean;
}

export interface SliceHeader {
	nalType: 1 | 5;
	nalRefIdc: number;
	firstMb: number;
	/** 0 P, 2 I (the "all slices" values 5 and 7 are folded onto them). */
	type: 0 | 2;
	ppsId: number;
	frameNum: number;
	idrPicId: number;
	pocLsb: number;
	deltaPocBottom: number;
	deltaPoc0: number;
	deltaPoc1: number;
	redundantPicCnt: number;
	/** Active list 0 size; 0 for I slices. */
	numRefIdx: number;
	/** Raw (modification_of_pic_nums_idc, value) pairs without the final 3; empty when absent. */
	refListModifications: Array<[number, number]>;
	/** IDR only. */
	noOutputOfPriorPics: boolean;
	longTermReference: boolean;
	/** Raw (operation, first value, second value) of adaptive marking; undefined when sliding. */
	marking?: Array<[number, number, number]>;
	cabacInitIdc: number;
	/** SliceQPY = 26 + pic_init_qp_minus26 + slice_qp_delta. */
	qp: number;
	disableDeblocking: 0 | 1 | 2;
	/** FilterOffsetA and FilterOffsetB, already doubled. */
	alphaOffset: number;
	betaOffset: number;
	/** Bit position of slice_data() in the unescaped RBSP (before CABAC alignment bits). */
	dataBit: number;
}
