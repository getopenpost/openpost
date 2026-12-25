/**
 * Ported from FreeCut (MIT) - src/types/transition.ts
 * Original: https://github.com/walterlow/freecut
 */

/**
 * Transition Types
 *
 * Transitions use a cut-centered, handle-based model: clips stay adjacent on
 * the timeline and the transition consumes hidden source handles around the
 * cut. Legacy overlap-based transitions may still exist in old projects.
 */

/**
 * Categories for organizing transitions in the UI
 */
export type TransitionCategory =
	| 'basic'
	| 'dissolve'
	| 'motion'
	| 'wipe'
	| 'iris'
	| 'shape'
	| 'custom';

/**
 * Built-in presentation IDs.
 * The type is widened to string so custom registry entries work seamlessly.
 */
export type BuiltinTransitionPresentation =
	| 'fade'
	| 'barnDoor'
	| 'wipe'
	| 'slide'
	| 'split'
	| 'flip'
	| 'clockWipe'
	| 'iris'
	| 'dissolve'
	| 'additiveDissolve'
	| 'blurDissolve'
	| 'bokehBlur'
	| 'dipToColorDissolve'
	| 'smoothCut'
	| 'sparkles'
	| 'glitch'
	| 'pixelate'
	| 'chromatic'
	| 'radialBlur'
	| 'liquidDistort'
	| 'lensWarpZoom'
	| 'lightLeakBurn'
	| 'filmGateSlip'
	| 'shapeReveal'
	| 'bandWipe'
	| 'centerWipe'
	| 'edgeWipe'
	| 'radialWipe'
	| 'spiralWipe'
	| 'venetianBlindWipe'
	| 'xWipe';

/**
 * Visual presentation styles for transitions.
 * Widened to `string` so the registry can accept custom IDs.
 * All BuiltinTransitionPresentation values are valid.
 */
export type TransitionPresentation = BuiltinTransitionPresentation | (string & {});

/**
 * Wipe direction options
 */
export type WipeDirection = 'from-left' | 'from-right' | 'from-top' | 'from-bottom';

/**
 * Slide direction options
 */
export type SlideDirection = 'from-left' | 'from-right' | 'from-top' | 'from-bottom';

/**
 * Flip direction options
 */
export type FlipDirection = 'from-left' | 'from-right' | 'from-top' | 'from-bottom';

/**
 * Timing function for transitions.
 * Extended with standard CSS easing names.
 */
export type TransitionTiming = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'cubic-bezier';

/**
 * Bezier control points for cubic-bezier timing
 */
export interface BezierPoints {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

/**
 * Registry-based definition for a transition effect.
 * Stored in the TransitionRegistry alongside its renderer.
 */
export interface TransitionDefinition {
	/** Unique identifier (matches the presentation key) */
	id: string;
	/** Display label */
	label: string;
	/** Short description */
	description: string;
	/** Category for UI grouping */
	category: TransitionCategory;
	/** Icon name from lucide-react */
	icon: string;
	/** Whether this transition supports directional variants */
	hasDirection: boolean;
	/** Available directions if hasDirection is true */
	directions?: Array<WipeDirection | SlideDirection | FlipDirection>;
	/** Supported timing functions */
	supportedTimings: TransitionTiming[];
	/** Default duration in frames */
	defaultDuration: number;
	/** Minimum duration in frames */
	minDuration: number;
	/** Maximum duration in frames */
	maxDuration: number;
	/** Whether this transition benefits from WebGL acceleration */
	requiresWebGL?: boolean;
	/** User-editable parameters supported by the renderer */
	parameters?: TransitionParameterDefinition[];
}

/** A `switch` is stored as 0 or 1. */
export type TransitionParameterType = 'number' | 'color' | 'select' | 'switch';

export interface TransitionParameterOption {
	value: string;
	/** English fallback; the UI localizes it through `localizedTransitionOptionLabel`. */
	label: string;
}

export interface TransitionParameterDefinition {
	/** Property key stored on Transition.properties */
	key: string;
	/** Display label */
	label: string;
	/** Control type */
	type: TransitionParameterType;
	/** Default value written when the property is unset */
	defaultValue: number | string | [number, number, number];
	/** Numeric slider bounds */
	min?: number;
	max?: number;
	step?: number;
	/** Optional display suffix */
	unit?: string;
	/** Short tooltip for the property row */
	description?: string;
	/** Color values are stored as normalized RGB arrays */
	valueFormat?: 'rgb-array';
	/** Choices for `select` parameters; the stored value is the option `value`. */
	options?: TransitionParameterOption[];
	/** Show this parameter only while another select parameter has the given value. */
	visibleWhen?: { key: string; value: string };
}

/**
 * Presentation configs are now generated from the transition registry
 * at runtime. See `@/features/editor/utils/transition-ui-config.ts`.
 */
