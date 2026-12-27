/**
 * Fail-closed safety checks for keeping source coded pictures during export.
 *
 * Unknown fields on a timeline item (for example `hide` or `steady` added by another feature)
 * and non-SDR / non-BT.709 colour descriptions must always refuse and fall back to rendering.
 */
import type { CropSettings, ItemTransform, TimelineItem } from '../project/types';
import type { SequenceParameters } from './avc/stream-types';

const UNSPECIFIED_COLOUR = 2;

/**
 * Exhaustive allowlist of known `TimelineItem` fields. Any own property outside this map with a
 * defined value forces a render so future visual features can never silently bypass rendering.
 */
const KNOWN_ITEM_KEYS = {
	// Identity and placement
	id: true,
	trackId: true,
	from: true,
	durationInFrames: true,
	label: true,
	type: true,
	disabled: true,
	sequenceColorGrade: true,
	mediaId: true,
	originId: true,
	multicam: true,
	linkedGroupId: true,
	compositionId: true,
	compositionWidth: true,
	compositionHeight: true,
	compositionControlOverrides: true,

	// Demo / shadow / callout / motion
	demo: true,
	clipShadow: true,
	callout: true,
	stabilization: true,
	hideAreas: true,

	// Source timing and streams
	sourceStart: true,
	sourceEnd: true,
	sourceDuration: true,
	sourceFps: true,
	audioStreamIndex: true,
	videoStreamIndex: true,
	speed: true,
	speedRamp: true,
	isReversed: true,

	// Lottie
	lottieTotalFrames: true,
	lottieFrameRate: true,
	lottieLoop: true,
	lottieReversed: true,
	lottieLoopMode: true,
	lottieSegmentStart: true,
	lottieSegmentEnd: true,
	lottiePhaseOffset: true,
	lottieMarkers: true,
	lottieAnimationId: true,
	lottieThemeId: true,
	lottieTextOverrides: true,
	lottieColorOverrides: true,
	lottieSlotOverrides: true,

	// Text and TextStyleFields
	timer: true,
	text: true,
	textSpans: true,
	textLayoutSize: true,
	spanLayout: true,
	textLayoutDrafts: true,
	textStylePresetId: true,
	textStyleScale: true,
	fontFamily: true,
	fontAssetId: true,
	fontSize: true,
	fontWeight: true,
	fontStyle: true,
	underline: true,
	color: true,
	backgroundColor: true,
	backgroundFit: true,
	textAlign: true,
	verticalAlign: true,
	lineHeight: true,
	letterSpacing: true,
	textShadow: true,
	strokeWidth: true,
	strokeColor: true,
	paddingX: true,
	paddingY: true,
	borderRadius: true,

	// Shape and masks
	shapeType: true,
	fillColor: true,
	fillEnabled: true,
	fillType: true,
	gradientStartColor: true,
	gradientEndColor: true,
	gradientAngle: true,
	strokeEnabled: true,
	strokeLineCap: true,
	strokeLineJoin: true,
	strokeMiterLimit: true,
	trimPathStart: true,
	trimPathEnd: true,
	trimPathOffset: true,
	taperStartWidth: true,
	taperEndWidth: true,
	taperStartLength: true,
	taperEndLength: true,
	shapeCornerRadius: true,
	shapeDirection: true,
	shapePoints: true,
	shapeInnerRadius: true,
	pathVertices: true,
	pathClosed: true,
	isMask: true,
	maskType: true,
	maskFeather: true,
	maskOpacity: true,
	maskInvert: true,
	maskScope: true,

	// Subtitles
	captionSource: true,
	cues: true,
	subtitleStyleScale: true,
	captionHighlightMode: true,
	karaokeActiveColor: true,
	karaokeActiveBackground: true,

	// Source dimensions and spatial transform
	sourceWidth: true,
	sourceHeight: true,
	transform: true,
	transformParent: true,
	crop: true,
	cornerPin: true,

	// Audio properties (do not alter video pixels)
	audioDetached: true,
	volume: true,
	audioFadeOffsets: true,
	audioFadeIn: true,
	audioFadeOut: true,
	audioFadeInCurve: true,
	audioFadeOutCurve: true,
	audioFadeInCurveX: true,
	audioFadeOutCurveX: true,
	audioDucking: true,
	audioEnhanceVoice: true,
	audioLoudness: true,
	audioEffects: true,
	audioPitchSemitones: true,
	audioPitchCents: true,
	audioNoiseReductionEnabled: true,
	audioNoiseReductionAmount: true,
	audioEqEnabled: true,
	audioEqOutputGainDb: true,
	audioEqBand1Enabled: true,
	audioEqBand1Type: true,
	audioEqBand1FrequencyHz: true,
	audioEqBand1GainDb: true,
	audioEqBand1Q: true,
	audioEqBand1SlopeDbPerOct: true,
	audioEqLowCutEnabled: true,
	audioEqLowCutFrequencyHz: true,
	audioEqLowCutSlopeDbPerOct: true,
	audioEqLowEnabled: true,
	audioEqLowType: true,
	audioEqLowGainDb: true,
	audioEqLowFrequencyHz: true,
	audioEqLowQ: true,
	audioEqLowMidEnabled: true,
	audioEqLowMidType: true,
	audioEqLowMidGainDb: true,
	audioEqLowMidFrequencyHz: true,
	audioEqLowMidQ: true,
	audioEqMidGainDb: true,
	audioEqHighMidEnabled: true,
	audioEqHighMidType: true,
	audioEqHighMidGainDb: true,
	audioEqHighMidFrequencyHz: true,
	audioEqHighMidQ: true,
	audioEqHighEnabled: true,
	audioEqHighType: true,
	audioEqHighGainDb: true,
	audioEqHighFrequencyHz: true,
	audioEqHighQ: true,
	audioEqBand6Enabled: true,
	audioEqBand6Type: true,
	audioEqBand6FrequencyHz: true,
	audioEqBand6GainDb: true,
	audioEqBand6Q: true,
	audioEqBand6SlopeDbPerOct: true,
	audioEqHighCutEnabled: true,
	audioEqHighCutFrequencyHz: true,
	audioEqHighCutSlopeDbPerOct: true,

	// Video properties, animation, effects, background, blend
	videoFadeOffsets: true,
	fadeIn: true,
	fadeOut: true,
	keyframes: true,
	vectorKeyframes: true,
	animationVersion: true,
	separatedVectorProperties: true,
	motionLayers: true,
	textMotion: true,
	effects: true,
	background: true,
	blendMode: true
} satisfies Record<keyof TimelineItem, true>;

const KNOWN_TRANSFORM_KEYS = {
	x: true,
	y: true,
	width: true,
	height: true,
	scaleX: true,
	scaleY: true,
	anchorX: true,
	anchorY: true,
	rotation: true,
	flipHorizontal: true,
	flipVertical: true,
	opacity: true,
	cornerRadius: true,
	aspectRatioLocked: true
} satisfies Record<keyof ItemTransform, true>;

const KNOWN_CROP_KEYS = {
	top: true,
	right: true,
	bottom: true,
	left: true,
	softness: true,
	refit: true
} satisfies Record<keyof CropSettings, true>;

const KNOWN_ITEM_KEY_SET = new Set<string>(Object.keys(KNOWN_ITEM_KEYS));
const KNOWN_TRANSFORM_KEY_SET = new Set<string>(Object.keys(KNOWN_TRANSFORM_KEYS));
const KNOWN_CROP_KEY_SET = new Set<string>(Object.keys(KNOWN_CROP_KEYS));

type CheckedItemObject = TimelineItem | ItemTransform | CropSettings;

function hasUnknownKeys(obj: CheckedItemObject, allowed: ReadonlySet<string>): boolean {
	for (const [key, value] of Object.entries(obj)) {
		if (value !== undefined && !allowed.has(key)) return true;
	}
	return false;
}

/**
 * True when an item (or its transform/crop) carries a property this exporter does not know how to
 * verify, such as hidden regions (`hide`) or stabilisation (`steady`) from newer project features.
 */
export function hasUnknownItemFields(item: TimelineItem): boolean {
	if (hasUnknownKeys(item, KNOWN_ITEM_KEY_SET)) return true;
	if (item.transform && hasUnknownKeys(item.transform, KNOWN_TRANSFORM_KEY_SET)) return true;
	if (item.crop && hasUnknownKeys(item.crop, KNOWN_CROP_KEY_SET)) return true;
	return false;
}

/**
 * True when VUI colour tags are compatible with OpenPost's limited-range BT.709 SDR export.
 * Refuses full-range video, BT.601, BT.2020, and HDR transfers (PQ = 16, HLG = 18).
 */
export function isSdrBt709Limited(colour: SequenceParameters['colour']): boolean {
	if (!colour) return true;
	if (colour.fullRange) return false;
	const primariesOk = colour.primaries === UNSPECIFIED_COLOUR || colour.primaries === 1;
	const transferOk =
		colour.transfer === UNSPECIFIED_COLOUR ||
		colour.transfer === 1 ||
		colour.transfer === 6 ||
		colour.transfer === 13;
	const matrixOk = colour.matrix === UNSPECIFIED_COLOUR || colour.matrix === 1;
	return primariesOk && transferOk && matrixOk;
}
