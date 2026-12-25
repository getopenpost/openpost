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
	/** Decoded picture buffer size from the VUI; undefined when not coded. */
	maxDecFrameBuffering?: number;
}

export interface PictureParameters {
	id: number;
	spsId: number;
	cabac: boolean;
	/** bottom_field_pic_order_in_frame_present_flag. */
	picOrderPresent: boolean;
	numRefIdxDefault: number;
	numRefIdxL1Default: number;
	weightedPred: boolean;
	weightedBipredIdc: number;
	initQp: number;
	chromaQpOffset: number;
	secondChromaQpOffset: number;
	deblockingControl: boolean;
	constrainedIntraPred: boolean;
	redundantPicCnt: boolean;
	transform8x8Mode: boolean;
	/** Flat scaling list weights (1..255, default 16) for Y, Cb and Cr, when present. */
	scalingWeights?: { y: number; u: number; v: number };
}

export interface PredWeightEntry {
	/** [luma_weight, luma_offset], omitted when luma_weight_flag is 0. */
	luma?: [number, number];
	/** [cb_weight, cb_offset, cr_weight, cr_offset], omitted when chroma_weight_flag is 0. */
	chroma?: [number, number, number, number];
}

export interface PredWeightTable {
	lumaLog2WeightDenom: number;
	chromaLog2WeightDenom: number;
	l0: PredWeightEntry[];
	l1: PredWeightEntry[];
}

export interface SliceHeader {
	nalType: 1 | 5;
	nalRefIdc: number;
	firstMb: number;
	/** 0 P, 1 B, 2 I (the "all slices" values 5..7 are folded onto them). */
	type: 0 | 1 | 2;
	ppsId: number;
	frameNum: number;
	idrPicId: number;
	pocLsb: number;
	deltaPocBottom: number;
	deltaPoc0: number;
	deltaPoc1: number;
	redundantPicCnt: number;
	/** B slices only. */
	directSpatialMvPred?: boolean;
	/** Active list 0 size; 0 for I slices. */
	numRefIdx: number;
	/** Active list 1 size; 0 for I and P slices. */
	numRefIdxL1?: number;
	/** Raw (modification_of_pic_nums_idc, value) pairs for list 0 without the final 3. */
	refListModifications: Array<[number, number]>;
	/** Raw (modification_of_pic_nums_idc, value) pairs for list 1 (B slices only). */
	refListModificationsL1?: Array<[number, number]>;
	/** Explicit weights, present for P slices with weightedPred or B slices with weightedBipredIdc 1. */
	predWeightTable?: PredWeightTable;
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
