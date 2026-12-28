import type { TimerSettings } from '../timers/timer';
import type { PaperBackgroundId } from '../effects/paper/catalog';
import type { GpuParamValues } from '../effects/gpu/types';
/**
 * Project document model for the OpenPost Video Editor.
 *
 * Ported from FreeCut (MIT) - types/project.ts - adapted to the current surface:
 * video / audio / image / Lottie / text / subtitle / shape / adjustment / controller /
 * composition items and reusable nested sequences.
 */

import type {
	BezierPoints as TransitionBezierPoints,
	TransitionPresentation,
	TransitionTiming,
	WipeDirection as TransitionDirection
} from '../transitions/types';
import type { CustomDefinition } from '../definitions/types';
import type { ProjectReview } from '../review/types';
import type { AudioEqFieldSource } from '../audio/audio-eq';
import type { AudioEqSettings, AudioNoiseReductionFieldSource } from '../audio/types';
import type { AudioPitchFieldSource } from '../audio/audio-pitch';

export type {
	BezierPoints as TransitionBezierPoints,
	TransitionTiming,
	WipeDirection as TransitionDirection
} from '../transitions/types';

/** Portions of each original fade outside a split clip, in seconds. */
export interface ClipFadeOffsets {
	in: number;
	out: number;
}

export interface AudioDuckingSettings {
	duckOthersDb: number;
	attackSec?: number;
	releaseSec?: number;
	targetTrackIds?: string[];
}

export const TIMELINE_ITEM_KINDS = [
	'video',
	'audio',
	'image',
	'lottie',
	'text',
	'subtitle',
	'shape',
	'adjustment',
	'controller',
	'composition',
	'background'
] as const;

export type TimelineItemKind = (typeof TIMELINE_ITEM_KINDS)[number];

export interface DemoPoint {
	x: number;
	y: number;
}
export interface DemoRegion extends DemoPoint {
	width: number;
	height: number;
}
export type DemoMotion = 'gentle' | 'smooth' | 'quick';
/** Half-open seconds in the original display-oriented source. */
export interface FocusZoom {
	id: string;
	start: number;
	end: number;
	target: DemoPoint;
	zoom: number;
	motion: DemoMotion | 'instant';
	/** 'auto' dynamically follows cursor click/move clusters inside this segment. */
	mode?: 'manual' | 'auto';
	/** Edge-snap margin (0–0.45) used by 'auto' mode so corners are cleanly reachable. */
	edgeSnapRatio?: number;
}
export interface DemoShadow {
	color: string;
	blur: number;
	offsetX: number;
	offsetY: number;
}
export interface PointerSample extends DemoPoint {
	time: number;
	glyph?: 'arrow' | 'hand' | 'text';
}
export interface PointerButton extends PointerSample {
	down: boolean;
	button: number;
}
export interface PointerTrack {
	id: string;
	samples: PointerSample[];
	buttons: PointerButton[];
}
export interface ManualPointerPoint extends PointerSample {
	id: string;
	click?: boolean;
}
export interface DemoCursor {
	trackId?: string;
	points?: ManualPointerPoint[];
	mode: 'pointer' | 'indicators' | 'hidden';
	size: number;
	smoothing: DemoMotion | 'off';
	halo: boolean;
	clickRing: boolean;
	color: string;
}
export interface DemoScreen {
	role: 'screen';
	focus?: FocusZoom[];
	framing?: 'fit' | 'cover' | 'follow-focus';
	cursor?: DemoCursor;
}
export interface DemoCamera {
	role: 'camera';
	screenItemId: string;
	scaleDuringZoom: number;
	pivot: DemoPoint;
}
export interface DemoCallout {
	screenItemId: string;
	region: DemoRegion;
	ellipse?: boolean;
}

export type ShapeType =
	| 'arrow'
	| 'highlight'
	| 'spotlight'
	| 'rectangle'
	| 'circle'
	| 'triangle'
	| 'ellipse'
	| 'star'
	| 'polygon'
	| 'heart'
	| 'path';

/** One normalized Bezier vertex. Handles are offsets from the vertex. */
export interface ShapePathVertex {
	position: [number, number];
	inHandle: [number, number];
	outHandle: [number, number];
	tangentMode?: 'corner' | 'smooth' | 'continuous' | 'broken';
}

export interface ItemTransform {
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	/** Render-time scale that does not change media or text layout bounds. */
	scaleX?: number;
	scaleY?: number;
	anchorX?: number;
	anchorY?: number;
	rotation?: number;
	flipHorizontal?: boolean;
	flipVertical?: boolean;
	opacity?: number;
	cornerRadius?: number;
	aspectRatioLocked?: boolean;
}

/** Concrete pose snapshot used to keep transform parenting visually stable. */
export interface TransformReference {
	x: number;
	y: number;
	width: number;
	height: number;
	rotation: number;
}

/** Bind-space relationship between one visual layer and its transform parent. */
export interface TransformParentBinding {
	parentItemId?: string;
	parentReference?: TransformReference;
	childLocalReference: TransformReference;
	childWorldReference: TransformReference;
}

export type MotionLayerBlendMode = 'add' | 'multiply';

export const TRANSFORM_ANIMATABLE_PROPERTIES = [
	'x',
	'y',
	'width',
	'height',
	'scaleX',
	'scaleY',
	'anchorX',
	'anchorY',
	'rotation',
	'opacity',
	'cornerRadius'
] as const;

export type TransformAnimatableProperty = (typeof TRANSFORM_ANIMATABLE_PROPERTIES)[number];

export interface MotionLayerKeyframe {
	id: string;
	frame: number;
	value: number;
	easing: EasingType;
	easingConfig?: EasingConfig;
}

export interface MotionLayerTrack {
	property: TransformAnimatableProperty;
	blend: MotionLayerBlendMode;
	keyframes: MotionLayerKeyframe[];
}

export interface MotionAnimationLayer {
	id: string;
	name: string;
	enabled: boolean;
	source: 'built-in-preset' | 'saved-preset';
	sourcePresetId: string;
	tracks: MotionLayerTrack[];
}

export const TEXT_MOTION_IN_PRESET_IDS = [
	'typewriter',
	'fade-up',
	'rise',
	'cascade',
	'pop',
	'blur-in',
	'slide-mask',
	'wave-in'
] as const;
export const TEXT_MOTION_OUT_PRESET_IDS = [
	'fade-down',
	'sink',
	'pop-out',
	'blur-out',
	'typewriter-erase'
] as const;
export const TEXT_MOTION_LOOP_PRESET_IDS = ['pulse', 'wave', 'shimmer', 'swing'] as const;

export type TextMotionInPresetId = (typeof TEXT_MOTION_IN_PRESET_IDS)[number];
export type TextMotionOutPresetId = (typeof TEXT_MOTION_OUT_PRESET_IDS)[number];
export type TextMotionLoopPresetId = (typeof TEXT_MOTION_LOOP_PRESET_IDS)[number];
export type TextMotionPresetId =
	| TextMotionInPresetId
	| TextMotionOutPresetId
	| TextMotionLoopPresetId;
export type TextMotionUnit = 'character' | 'word' | 'line' | 'whole-clip';
export type TextMotionOrder = 'forward' | 'backward' | 'center' | 'random';
export type TextMotionEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'overshoot';
export type TextMotionSlot = 'in' | 'out' | 'loop';

export interface TextMotionEffectBase {
	durationFrames: number;
	offsetFrames?: number;
	staggerFrames: number;
	intensity: number;
	order: TextMotionOrder;
	easing: TextMotionEasing;
	seed: number;
	unit?: TextMotionUnit;
}

export interface TextMotionInEffect extends TextMotionEffectBase {
	presetId: TextMotionInPresetId;
}

export interface TextMotionOutEffect extends TextMotionEffectBase {
	presetId: TextMotionOutPresetId;
}

export interface TextMotionLoopEffect extends TextMotionEffectBase {
	presetId: TextMotionLoopPresetId;
}

export type TextMotionEffect = TextMotionInEffect | TextMotionOutEffect | TextMotionLoopEffect;

export interface TextMotionSpec {
	in?: TextMotionInEffect;
	out?: TextMotionOutEffect;
	loop?: TextMotionLoopEffect;
}

export interface CropSettings {
	top: number;
	right: number;
	bottom: number;
	left: number;
	softness?: number;
	/** Fit the cropped source region back into the item bounds. */
	refit?: boolean;
}

/** Four local-pixel offsets stored against the item size where they were authored. */
export interface TimelineItemCornerPin {
	topLeft: [number, number];
	topRight: [number, number];
	bottomRight: [number, number];
	bottomLeft: [number, number];
	referenceWidth?: number;
	referenceHeight?: number;
}

/** A persisted playback-rate anchor positioned in source-native frames. */
export interface SpeedRampPoint {
	id: string;
	sourceFrame: number;
	speed: number;
	/** Interpolation from this anchor to the next anchor. */
	easing: EasingType;
	easingConfig?: EasingConfig;
}

/** The twelve named easing curves, defined in `timeline/easing.ts`. */
export type NamedEasing =
	| 'linear'
	| 'hold'
	| 'smooth'
	| 'ease-in'
	| 'ease-out'
	| 'snappy'
	| 'anticipate'
	| 'overshoot'
	| 'gentle-spring'
	| 'bouncy-spring'
	| 'snappy-spring'
	| 'wobbly-spring';

/** A named curve, a custom bezier (`cubic-bezier`) or a custom spring (`spring`). */
export type EasingType = NamedEasing | 'cubic-bezier' | 'spring';

export interface BezierControlPoints {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

export interface SpringParameters {
	tension: number;
	friction: number;
	mass: number;
}

/** Parameters of a custom curve. Named curves carry no config. */
export interface EasingConfig {
	type: 'cubic-bezier' | 'spring';
	bezier?: BezierControlPoints;
	spring?: SpringParameters;
}

export const DEFAULT_SPRING_PARAMS: SpringParameters = {
	tension: 170,
	friction: 26,
	mass: 1
};

export const DEFAULT_BEZIER_POINTS: BezierControlPoints = {
	x1: 0.42,
	y1: 0,
	x2: 0.58,
	y2: 1
};

/** Stable effect-parameter lane in the persisted keyframe map. */
export type EffectKeyframeProperty = `effect:${string}:${string}:${string}`;

export type PathVertexKeyframeComponent =
	| 'positionX'
	| 'positionY'
	| 'inX'
	| 'inY'
	| 'outX'
	| 'outY';

/** Stable scalar lane for one coordinate of one path vertex. */
export type PathVertexKeyframeProperty = `pathVertex:${number}:${PathVertexKeyframeComponent}`;

/** Built-in property that can be animated with per-item keyframes. */
export type BuiltInKeyframeProperty =
	| 'x'
	| 'y'
	| 'width'
	| 'height'
	| 'scaleX'
	| 'scaleY'
	| 'anchorX'
	| 'anchorY'
	| 'rotation'
	| 'opacity'
	| 'cornerRadius'
	| 'backgroundRotation'
	| 'backgroundScale'
	| 'backgroundOffsetX'
	| 'backgroundOffsetY'
	| 'backgroundSmoothness'
	| 'backgroundDensity'
	| 'backgroundForegroundOpacity'
	| 'cropLeft'
	| 'cropRight'
	| 'cropTop'
	| 'cropBottom'
	| 'cropSoftness'
	| 'volume'
	| 'textStyleScale'
	| 'fontSize'
	| 'fontWeight'
	| 'lineHeight'
	| 'letterSpacing'
	| 'paddingX'
	| 'paddingY'
	| 'borderRadius'
	| 'textShadowOffsetX'
	| 'textShadowOffsetY'
	| 'textShadowBlur'
	| 'strokeWidth'
	| 'trimPathStart'
	| 'trimPathEnd'
	| 'trimPathOffset'
	| 'taperStartWidth'
	| 'taperEndWidth'
	| 'taperStartLength'
	| 'taperEndLength';

/** Property that can be animated with per-item keyframes. */
export type KeyframeProperty =
	| BuiltInKeyframeProperty
	| PathVertexKeyframeProperty
	| EffectKeyframeProperty;

/** Identifies one preset application so it can be removed without touching manual animation. */
export interface AnimationKeyframeSource {
	applicationId: string;
	kind: 'built-in-preset' | 'saved-preset';
	presetId: string;
	presetName: string;
}

/**
 * Parallel frame/value arrays for one animated property. Frames ascend and
 * are relative to the item's start (`from`), so tracks survive item moves.
 */
export interface KeyframeTrack {
	frames: number[];
	values: number[];
	/** Stable IDs and outgoing segment easing. Missing arrays mean legacy linear tracks. */
	ids?: string[];
	easings?: EasingType[];
	easingConfigs?: Array<EasingConfig | null>;
	sources?: Array<AnimationKeyframeSource | null>;
}

/** Per-property keyframe tracks stored on a timeline item. */
export type ItemKeyframes = Partial<Record<KeyframeProperty, KeyframeTrack>>;

export type VectorKeyframeProperty = 'position' | 'scale' | 'anchor';

export const COMPOSITION_CONTROLS_VERSION = 1 as const;
export type CompositionControlProperty =
	| 'text.text'
	| 'text.color'
	| 'shape.fillColor'
	| 'shape.strokeColor'
	| 'image.mediaId';
export type CompositionControlKind = 'text' | 'color' | 'image';
export interface CompositionControlDefinition {
	id: string;
	name: string;
	targetItemId: string;
	property: CompositionControlProperty;
	kind: CompositionControlKind;
	defaultValue: string;
	/** One line of a multi-line text template (`textSpans[spanIndex]`); unset for plain text. */
	spanIndex?: number;
}
export interface CompositionControlSchema {
	version: typeof COMPOSITION_CONTROLS_VERSION;
	controls: CompositionControlDefinition[];
}
export type CompositionControlOverrides = Record<string, string>;

/** Two-dimensional value used by coupled transform animation. */
export interface Vector2 {
	x: number;
	y: number;
}

/** Spatial Bezier handles stored as offsets from their keyframe value. */
export interface SpatialBezierTangents {
	inTangent: Vector2;
	outTangent: Vector2;
	/** Keep the handles opposite and collinear while either handle moves. */
	continuous?: boolean;
}

/** A coupled vector keyframe with temporal and spatial interpolation. */
export interface VectorKeyframe {
	id: string;
	frame: number;
	value: Vector2;
	easing: EasingType;
	easingConfig?: EasingConfig;
	spatial?: SpatialBezierTangents;
	source?: AnimationKeyframeSource;
}

export type ItemVectorKeyframes = Partial<Record<VectorKeyframeProperty, VectorKeyframe[]>>;

/** One scalar key stored inside a portable saved animation recipe. */
export interface AnimationPresetKeyframe {
	id: string;
	frame: number;
	value: number;
	easing: EasingType;
	easingConfig?: EasingConfig;
}

export interface AnimationPresetProperty {
	property: KeyframeProperty;
	keyframes: AnimationPresetKeyframe[];
}

export type AnimationPresetVectorKeyframe = Omit<VectorKeyframe, 'source'>;

export interface AnimationPresetVectorProperty {
	property: VectorKeyframeProperty;
	keyframes: AnimationPresetVectorKeyframe[];
}

/** Project-scoped animation recipe captured from one compatible clip type. */
export interface AnimationPreset {
	id: string;
	name: string;
	sourceItemType: TimelineItemKind;
	properties: AnimationPresetProperty[];
	vectorProperties?: AnimationPresetVectorProperty[];
	effects: import('../effects/types').ItemEffect[];
	motionLayers?: MotionAnimationLayer[];
	textMotion?: TextMotionSpec;
	sourceDurationInFrames: number;
	createdAt: number;
}

/** Styling for text items and caption rendering. */
export interface TextStyleFields {
	fontFamily?: string;
	/** Project-owned media asset used to restore a custom font independently of the brand kit. */
	fontAssetId?: string;
	fontSize?: number;
	fontWeight?: number;
	fontStyle?: 'normal' | 'italic';
	underline?: boolean;
	color?: string;
	backgroundColor?: string;
	backgroundFit?: 'box' | 'content';
	textAlign?: 'left' | 'center' | 'right';
	verticalAlign?: 'top' | 'middle' | 'bottom';
	lineHeight?: number;
	letterSpacing?: number;
	textShadow?: {
		blur: number;
		color: string;
		offsetX: number;
		offsetY: number;
	};
	strokeWidth?: number;
	strokeColor?: string;
	paddingX?: number;
	paddingY?: number;
	borderRadius?: number;
}

/** One independently styled line group inside a text item. */
export interface TextSpan {
	text: string;
	fontSize?: number;
	fontFamily?: string;
	/** Project-owned media asset used to restore this span's custom font. */
	fontAssetId?: string;
	fontWeight?: number;
	fontStyle?: 'normal' | 'italic';
	underline?: boolean;
	color?: string;
	letterSpacing?: number;
}

export type TextSingleLayoutDraft = TextSpan;

/** Preserves the creator's copy and inline styling while switching layouts. */
export interface TextLayoutDrafts {
	single?: TextSingleLayoutDraft;
	twoSpans?: TextSpan[];
	threeSpans?: TextSpan[];
}

export type TextSpanLayout = 'stack' | 'inline';

export type TextStylePresetId =
	| 'clean-title'
	| 'poster'
	| 'outline-pill'
	| 'lower-third'
	| 'speaker-card'
	| 'cinematic'
	| 'quote'
	| 'neon'
	| 'headline-stack'
	| 'breaking-update'
	| 'event-card'
	| 'launch-stack'
	| 'badge';

/** Where a subtitle item's cues came from. */
interface CaptionSourceBase {
	clipId: string;
	mediaId: string;
	importedAt?: number;
}

export interface TranscriptCaptionSource extends CaptionSourceBase {
	type: 'transcript';
	/** Source window used for transcription, before timeline speed scaling. */
	sourceStartSeconds?: number;
	/** Exclusive end of the transcribed source window. */
	sourceEndSeconds?: number;
	/** Playback speed used when source-second word timings became cue frames. */
	playbackSpeed?: number;
	/** Whether cue frames advance from the source window end toward its start. */
	isReversed?: boolean;
	/**
	 * Set once the cue text is edited directly. Detached captions keep their own text when the
	 * transcript changes; attached ones are rebuilt from it.
	 */
	detached?: boolean;
	/** Cue layout used when the layer is built from the transcript. */
	wordsPerLine?: number;
	maxLines?: number;
}

export interface SubtitleImportCaptionSource extends CaptionSourceBase {
	type: 'subtitle-import';
	fileName?: string;
	format?: 'srt' | 'vtt' | 'ass';
}

export interface EmbeddedSubtitleCaptionSource extends CaptionSourceBase {
	type: 'embedded-subtitles';
	trackNumber: number;
	language: string;
	trackName?: string;
	codecId: string;
}

export type CaptionSource =
	| TranscriptCaptionSource
	| SubtitleImportCaptionSource
	| EmbeddedSubtitleCaptionSource;

export interface SubtitleCue {
	id: string;
	startFrame: number;
	endFrame: number;
	text: string;
	words?: SubtitleWord[];
}

export interface SubtitleWord {
	id: string;
	startFrame: number;
	endFrame: number;
	text: string;
}

export type BackgroundKind = 'mesh-gradient' | 'pattern' | 'shader';
export type BackgroundPatternKind = 'dots' | 'grid' | 'stripes' | 'checker';

export interface BackgroundMeshBackground {
	kind: 'mesh-gradient';
	colors: [string, string, string, string];
	smoothness: number;
	rotation: number;
	scale: number;
	offsetX: number;
	offsetY: number;
}

export interface BackgroundPatternBackground {
	kind: 'pattern';
	pattern: BackgroundPatternKind;
	foreground: string;
	background: string;
	scale: number;
	rotation: number;
	offsetX: number;
	offsetY: number;
	density: number;
	foregroundOpacity: number;
}

export type BackgroundShader =
	| 'mesh'
	| 'swirl'
	| 'clouds'
	| 'neural'
	| `paper:${PaperBackgroundId}`;

export interface ShaderBackground {
	kind: 'shader';
	shader: BackgroundShader;
	parameters?: GpuParamValues;
	colors: [string, string, string, string];
	speed: number;
	phase: number;
	detail: number;
	rotation: number;
	scale: number;
	offsetX: number;
	offsetY: number;
}

export type ProceduralBackground =
	| BackgroundMeshBackground
	| BackgroundPatternBackground
	| ShaderBackground;

export interface TimelineItem
	extends
		TextStyleFields,
		AudioEqFieldSource,
		AudioPitchFieldSource,
		AudioNoiseReductionFieldSource {
	id: string;
	trackId: string;
	from: number;
	durationInFrames: number;
	label: string;
	type: TimelineItemKind;
	demo?: DemoScreen | DemoCamera;
	clipShadow?: DemoShadow;
	callout?: DemoCallout;
	/** Per-clip stabilization settings and measured camera-motion slice. */
	stabilization?: import('../motion/types').ClipStabilization;
	/** Redacted areas (blur, pixelate, or cover) in source coordinates. */
	hideAreas?: import('../motion/types').HideArea[];
	/** Disabled clips (Shift+E) keep their place but are neither seen nor heard in export. */
	disabled?: boolean;
	/** Dedicated sequence-wide adjustment layer used by the Color workspace. */
	sequenceColorGrade?: boolean;
	mediaId?: string;
	originId?: string;
	/**
	 * A piece of a camera group: which angle it shows, or whose sound it plays. `standIn` marks a
	 * piece nobody chose, shown because the chosen camera was not recording.
	 */
	multicam?: { groupId: string; angleId: string; standIn?: boolean };
	linkedGroupId?: string;
	/** Reusable nested timeline referenced by composition and companion audio items. */
	compositionId?: string;
	compositionWidth?: number;
	compositionHeight?: number;
	/** Per-instance values for controls published by a reusable composition. */
	compositionControlOverrides?: CompositionControlOverrides;

	// Source boundaries for media items (frames at the source's frame rate)
	sourceStart?: number;
	sourceEnd?: number;
	sourceDuration?: number;
	sourceFps?: number;
	/** Which of the source file's audio streams this clip plays; absent means the primary one. */
	audioStreamIndex?: number;
	/** Which of the source file's video streams this clip shows; absent means the primary one. */
	videoStreamIndex?: number;
	speed?: number;
	/** Source-anchored speed curve shared by preview, audio, transcript edits, and export. */
	speedRamp?: SpeedRampPoint[];
	/** Play the selected source window from its exclusive end back to its start. */
	isReversed?: boolean;

	// Lottie playback
	lottieTotalFrames?: number;
	lottieFrameRate?: number;
	lottieLoop?: boolean;
	lottieReversed?: boolean;
	lottieLoopMode?: 'loop' | 'pingpong';
	lottieSegmentStart?: number;
	lottieSegmentEnd?: number;
	/** Project-frame phase carried by a split clip so its animation does not restart. */
	lottiePhaseOffset?: number;
	lottieMarkers?: Array<{ name: string; start: number; duration: number }>;
	lottieAnimationId?: string;
	lottieThemeId?: string;
	lottieTextOverrides?: Record<string, string>;
	lottieColorOverrides?: Record<string, string>;
	lottieSlotOverrides?: Record<string, number | [number, number]>;

	// Text items
	timer?: TimerSettings;
	text?: string;
	textSpans?: TextSpan[];
	/** Derived local layout bounds for inherited text rendering, never authored. */
	textLayoutSize?: { width: number; height: number };
	spanLayout?: TextSpanLayout;
	textLayoutDrafts?: TextLayoutDrafts;
	textStylePresetId?: TextStylePresetId;
	textStyleScale?: number;

	// Shape items
	shapeType?: ShapeType;
	fillColor?: string;
	fillEnabled?: boolean;
	fillType?: 'solid' | 'linear';
	gradientStartColor?: string;
	gradientEndColor?: string;
	gradientAngle?: number;
	strokeEnabled?: boolean;
	strokeColor?: string;
	strokeWidth?: number;
	strokeLineCap?: 'butt' | 'round' | 'square';
	strokeLineJoin?: 'miter' | 'round' | 'bevel';
	strokeMiterLimit?: number;
	/** Visible stroke range as percentages of the shape outline. */
	trimPathStart?: number;
	trimPathEnd?: number;
	/** Cyclic phase for the visible stroke range, in degrees. */
	trimPathOffset?: number;
	/** Stroke-width percentages at the start and end of the visible range. */
	taperStartWidth?: number;
	taperEndWidth?: number;
	/** Percentages of the visible range used to ease each taper to full width. */
	taperStartLength?: number;
	taperEndLength?: number;
	shapeCornerRadius?: number;
	shapeDirection?: 'up' | 'down' | 'left' | 'right';
	shapePoints?: number;
	shapeInnerRadius?: number;
	pathVertices?: ShapePathVertex[];
	pathClosed?: boolean;
	isMask?: boolean;
	maskType?: 'clip' | 'alpha';
	maskFeather?: number;
	maskOpacity?: number;
	maskInvert?: boolean;
	/** `layer` clips only the next picture track below the mask. Absent clips every track below. */
	maskScope?: 'layer';

	// Subtitle items own the full cue list and render the active cue per frame
	captionSource?: CaptionSource;
	cues?: SubtitleCue[];
	subtitleStyleScale?: number;
	/** Caption highlight mode for word-level karaoke highlighting. */
	captionHighlightMode?: 'normal' | 'karaoke';
	/** Active karaoke word foreground color. */
	karaokeActiveColor?: string;
	/** Optional active karaoke word background/accent. */
	karaokeActiveBackground?: string;

	// Source dimensions (video/image)
	sourceWidth?: number;
	sourceHeight?: number;

	transform?: ItemTransform;
	/** Optional Motion hierarchy. Controllers participate but never render. */
	transformParent?: TransformParentBinding;
	crop?: CropSettings;
	cornerPin?: TimelineItemCornerPin;

	// Audio properties
	/** Audio was moved to a separate clip; unlinking or deleting it must not restore this source. */
	audioDetached?: boolean;
	volume?: number;
	audioFadeOffsets?: ClipFadeOffsets;
	audioFadeIn?: number;
	audioFadeOut?: number;
	audioFadeInCurve?: number;
	audioFadeOutCurve?: number;
	audioFadeInCurveX?: number;
	audioFadeOutCurveX?: number;
	audioDucking?: AudioDuckingSettings;
	/** Enhance voice is on at this strength; its chain lives in the EQ, rack, NR and loudness fields. */
	audioEnhanceVoice?: import('../audio/types').AudioEnhanceVoiceSettings;
	/** Loudness normalization after the effect rack, shared by preview and export. */
	audioLoudness?: import('../audio/types').AudioLoudnessSettings;

	// Video properties
	videoFadeOffsets?: ClipFadeOffsets;
	fadeIn?: number;
	fadeOut?: number;

	// Animated properties (keyframes override the static values above)
	keyframes?: ItemKeyframes;
	/**
	 * Coupled transform animation. Kept beside the scalar map so legacy
	 * projects remain valid and scalar-property code cannot mistake metadata
	 * for a numeric track.
	 */
	vectorKeyframes?: ItemVectorKeyframes;
	animationVersion?: 2;
	separatedVectorProperties?: VectorKeyframeProperty[];
	/** Named additive animation layers (applied motion presets) evaluated after base keyframes. */
	motionLayers?: MotionAnimationLayer[];
	/** Independent per-unit text animation slots evaluated in preview and export. */
	textMotion?: TextMotionSpec;

	// Clip effects (GPU effect stack; see effects/types.ts)
	effects?: import('#lib/video-editor/effects/types.ts').ItemEffect[];

	// Ordered audio effect rack after EQ and fades, shared by preview and export
	audioEffects?: import('../audio/audio-effects').AudioEffect[];

	// Procedural background (mesh gradient / repeatable pattern). Only for `background` items.
	background?: ProceduralBackground;

	// Per-clip compositing blend mode for the GPU pipeline (25 modes; see
	// effects/gpu/blend-modes.ts). Absent/'normal' keeps opacity-only blending.
	blendMode?: import('#lib/video-editor/effects/gpu/blend-modes.ts').BlendMode;
}

export interface TimelineTrack {
	id: string;
	name: string;
	/** Organizational rows never accept timeline items. Groups are one level deep. */
	isGroup?: boolean;
	/** A media track may belong to one group. Group rows cannot have a parent. */
	parentTrackId?: string;
	/** Presentation state only. It does not hide children from preview or export. */
	isCollapsed?: boolean;
	kind?: 'video' | 'audio';
	height: number;
	locked: boolean;
	syncLock?: boolean;
	visible: boolean;
	muted: boolean;
	solo: boolean;
	volume?: number;
	/** Per-track parametric EQ inserted after clip EQ and before bus EQ. */
	audioEq?: AudioEqSettings;
	color?: string;
	order: number;
}

export interface TimelineMarker {
	id: string;
	frame: number;
	label?: string;
	color: string;
	kind?: 'beat' | 'downbeat';
	sourceItemId?: string;
}

export type TransitionPropertyValue = number | string | [number, number, number];

export interface TimelineTransition {
	id: string;
	/** Legacy display type. New projects use `presentation` for the renderer. */
	type: 'crossfade' | 'fade-black';
	presentation?: TransitionPresentation;
	timing?: TransitionTiming;
	direction?: TransitionDirection;
	bezierPoints?: TransitionBezierPoints;
	properties?: Record<string, TransitionPropertyValue>;
	durationInFrames: number;
	/** 0 starts at the cut, 0.5 centers on it, and 1 ends at the cut. */
	alignment?: number;
	fromItemId: string;
	toItemId: string;
}

export interface ProjectTimeline {
	pointerTracks?: PointerTrack[];
	tracks: TimelineTrack[];
	items: TimelineItem[];

	// Playback and view state
	currentFrame?: number;
	zoomLevel?: number;
	scrollPosition?: number;

	// In/Out points
	inPoint?: number;
	outPoint?: number;

	markers?: TimelineMarker[];
	transitions?: TimelineTransition[];
	/** Ordered reusable timelines promoted to tabs. Main stays implicit. */
	topLevelSequenceIds?: string[];
	/** Reusable nested timelines. The same entry can be a tab and a nested clip. */
	compositions?: SubComposition[];
	/** Persisted master-bus level in dB. */
	masterVolumeDb?: number;
	/** Persisted master-bus mute. */
	masterMuted?: boolean;
	/** Master-bus parametric EQ applied after all track and clip stages. */
	busAudioEq?: AudioEqSettings;
}

/** One recording of a camera group. Its clips sit on its own track, which holds its timing. */
export interface MulticamAngle {
	id: string;
	name: string;
	trackId: string;
}

export interface SubComposition {
	/** Set on a camera group: synced recordings of one moment. Files without a picture come last. */
	multicam?: { angles: MulticamAngle[]; soundId?: string };
	pointerTracks?: PointerTrack[];
	/** Editable hold between fixed entrance and exit events in a saved block. */
	reusableHold?: { start: number; end: number };
	id: string;
	name: string;
	/** Template fields: layer properties each instance of this sequence can override. */
	compositionControls?: CompositionControlSchema;
	items: TimelineItem[];
	tracks: TimelineTrack[];
	transitions: TimelineTransition[];
	fps: number;
	width: number;
	height: number;
	durationInFrames: number;
	backgroundColor?: string;
	markers?: TimelineMarker[];
	inPoint?: number | null;
	outPoint?: number | null;
	masterVolumeDb?: number;
	masterMuted?: boolean;
	/** Sequence-bus parametric EQ applied after nested track and clip stages. */
	busAudioEq?: AudioEqSettings;
}

export interface ProjectResolution {
	width: number;
	height: number;
	fps: number;
	backgroundColor?: string;
}

/** Immutable source descriptor for one font file collected into the project. */
export interface ProjectFontAsset {
	id: string;
	sourceAssetId?: string;
	family: string;
	weight: number;
	style: 'normal' | 'italic';
}

export interface Project {
	id: string;
	name: string;
	description: string;
	createdAt: number;
	updatedAt: number;
	duration: number;
	/**
	 * Schema version for migrations. Projects without this field are version 1.
	 */
	schemaVersion?: number;
	/** Identifies OpenPost's project schema history. */
	schemaFamily?: 'openpost';
	thumbnailId?: string;
	metadata: ProjectResolution;
	/** Splits and trims of video clips snap to source keyframes, so exports can copy packets. */
	snapCutsToKeyframes?: boolean;
	/** Opens in Quick trim: a kept-range list over one source with instant export. */
	quickTrim?: boolean;
	timeline?: ProjectTimeline;
	/** Saved animation recipes that travel with this project document. */
	animationPresets?: AnimationPreset[];
	/** Transitions and effects made in this project, every version a clip may still use. */
	definitions?: CustomDefinition[];
	/** Reusable project-owned fonts, including their source file descriptors. */
	fontAssets?: ProjectFontAsset[];
	/** Notes and approvals people and agents exchange while they work. */
	review?: ProjectReview;
	/**
	 * Root folder handle for the project's media files. Non-serializable —
	 * stripped on save and re-attached from the handles registry on load.
	 */
	rootFolderHandle?: FileSystemDirectoryHandle;
	rootFolderName?: string;
}
