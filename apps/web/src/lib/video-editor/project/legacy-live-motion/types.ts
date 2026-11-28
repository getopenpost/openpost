/**
 * Live motion records stored on clips before schema 16: procedural behaviours
 * (float, breath, shake, sway, spin), direct property links and property
 * expressions. Schema 16 bakes them into keyframes (`bake.ts`); nothing else
 * reads them.
 */
import type { TimelineItem, VectorKeyframeProperty } from '../types';

export type MotionModifierType = 'float-drift' | 'breath-pulse' | 'micro-shake' | 'sway' | 'spin';
export type MotionModifierChannel =
	| 'x'
	| 'y'
	| 'width'
	| 'height'
	| 'scaleX'
	| 'scaleY'
	| 'rotation'
	| 'opacity';
export type MotionModifierChannelGains = Partial<Record<MotionModifierChannel, number>>;

export interface MotionModifier {
	version?: 2;
	id: string;
	type: MotionModifierType;
	enabled: boolean;
	amplitude: number;
	frequency: number;
	phaseFrames: number;
	seed: number;
	channelGains?: MotionModifierChannelGains;
}

export type ShapeLinkableProperty =
	| 'trimPathStart'
	| 'trimPathEnd'
	| 'trimPathOffset'
	| 'taperStartWidth'
	| 'taperEndWidth'
	| 'taperStartLength'
	| 'taperEndLength';
export type ScalarLinkableProperty =
	| 'x'
	| 'y'
	| 'width'
	| 'height'
	| 'anchorX'
	| 'anchorY'
	| 'rotation'
	| 'opacity'
	| 'cornerRadius'
	| ShapeLinkableProperty;
export type DirectLinkableProperty = ScalarLinkableProperty | VectorKeyframeProperty;

export interface DirectPropertyLink {
	type: 'link';
	targetProperty: DirectLinkableProperty;
	sourceItemId: string;
	sourceProperty: DirectLinkableProperty;
	enabled: boolean;
	timeOffsetFrames: number;
}

export interface PropertyExpression {
	type: 'expression';
	targetProperty: DirectLinkableProperty;
	source: string;
	enabled: boolean;
}

/** A stored clip as schema 15 and earlier could write it. */
export type LegacyLiveMotionItem = TimelineItem & {
	motionModifiers?: MotionModifier[];
	propertyLinks?: DirectPropertyLink[];
	expressions?: PropertyExpression[];
};
