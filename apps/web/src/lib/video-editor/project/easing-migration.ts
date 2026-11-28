/**
 * Schema 15: move stored easing onto the named-curve vocabulary.
 *
 * Before schema 15 a segment's curve came from its config when one was
 * stored (bezier or spring parameters, whatever the easing label said) and
 * otherwise from the label: quadratic `ease-in`, `ease-out` and
 * `ease-in-out`, `hold`, and default bezier or spring parameters. Each stored
 * curve becomes a named curve when it is exactly one, and otherwise a custom
 * bezier or spring with the same parameters, so old animations keep their
 * motion. The quadratic in and out curves are exact cubic beziers; the
 * piecewise quadratic in-out is stored as its closest symmetric bezier
 * (within 0.32% of the old value everywhere).
 */
import type {
	AnimationPreset,
	BezierControlPoints,
	EasingConfig,
	EasingType,
	ItemVectorKeyframes,
	KeyframeTrack,
	MotionAnimationLayer,
	Project,
	SpeedRampPoint,
	SpringParameters,
	TimelineItem
} from './types';
import { DEFAULT_BEZIER_POINTS, DEFAULT_SPRING_PARAMS } from './types';
import { namedEasingForBezier } from '../timeline/easing';

interface StoredEasing {
	easing: EasingType;
	easingConfig?: EasingConfig;
}

const QUADRATIC_IN: BezierControlPoints = { x1: 1 / 3, y1: 0, x2: 2 / 3, y2: 1 / 3 };
const QUADRATIC_OUT: BezierControlPoints = { x1: 1 / 3, y1: 2 / 3, x2: 2 / 3, y2: 1 };
const QUADRATIC_IN_OUT: BezierControlPoints = { x1: 0.485, y1: 0.0425, x2: 0.515, y2: 0.9575 };

function fromBezier(points: BezierControlPoints): StoredEasing {
	const named = namedEasingForBezier(points);
	return named
		? { easing: named }
		: { easing: 'cubic-bezier', easingConfig: { type: 'cubic-bezier', bezier: { ...points } } };
}

function fromSpring(spring: SpringParameters): StoredEasing {
	return { easing: 'spring', easingConfig: { type: 'spring', spring: { ...spring } } };
}

function fromLegacyLabel(label: string | undefined): StoredEasing {
	switch (label) {
		case 'hold':
			return { easing: 'hold' };
		case 'ease-in':
			return fromBezier(QUADRATIC_IN);
		case 'ease-out':
			return fromBezier(QUADRATIC_OUT);
		case 'ease-in-out':
			return fromBezier(QUADRATIC_IN_OUT);
		case 'cubic-bezier':
			return fromBezier(DEFAULT_BEZIER_POINTS);
		case 'spring':
			return fromSpring(DEFAULT_SPRING_PARAMS);
		default:
			return { easing: 'linear' };
	}
}

/** The schema 15 easing for one pre-15 segment (label plus optional config). */
export function migrateLegacyEasing(
	label: string | undefined,
	config:
		| { type?: string; bezier?: BezierControlPoints; spring?: SpringParameters }
		| null
		| undefined
): StoredEasing {
	if (!config) return fromLegacyLabel(label);
	if (config.type === 'cubic-bezier') return fromBezier(config.bezier ?? DEFAULT_BEZIER_POINTS);
	if (config.type === 'spring') return fromSpring(config.spring ?? DEFAULT_SPRING_PARAMS);
	return fromLegacyLabel(config.type);
}

function migrateEntry<T extends { easing: EasingType; easingConfig?: EasingConfig }>(entry: T): T {
	const { easingConfig: _previous, ...rest } = entry;
	const next = migrateLegacyEasing(entry.easing, entry.easingConfig);
	// SAFETY: only `easing` and `easingConfig` change, to values of their declared types;
	// every other field of T is copied unchanged.
	return {
		...rest,
		easing: next.easing,
		...(next.easingConfig && { easingConfig: next.easingConfig })
	} as T;
}

function migrateTrack(track: KeyframeTrack): KeyframeTrack {
	if (!track.easings && !track.easingConfigs) return track;
	const migrated = track.frames.map((_, index) =>
		migrateLegacyEasing(track.easings?.[index], track.easingConfigs?.[index])
	);
	return {
		...track,
		easings: migrated.map((entry) => entry.easing),
		easingConfigs: migrated.map((entry) => entry.easingConfig ?? null)
	};
}

function migrateVectorKeyframes(vectors: ItemVectorKeyframes): ItemVectorKeyframes {
	return Object.fromEntries(
		Object.entries(vectors).map(([property, keyframes]) => [
			property,
			keyframes?.map((keyframe) => migrateEntry(keyframe))
		])
	);
}

function migrateMotionLayers(layers: MotionAnimationLayer[]): MotionAnimationLayer[] {
	return layers.map((layer) => ({
		...layer,
		tracks: layer.tracks.map((track) => ({
			...track,
			keyframes: track.keyframes.map((keyframe) => migrateEntry(keyframe))
		}))
	}));
}

function migrateSpeedRamp(points: SpeedRampPoint[]): SpeedRampPoint[] {
	return points.map((point) => migrateEntry(point));
}

function migrateItem(item: TimelineItem): TimelineItem {
	return {
		...item,
		...(item.keyframes && {
			keyframes: Object.fromEntries(
				Object.entries(item.keyframes).map(([property, track]) => [
					property,
					track && migrateTrack(track)
				])
			)
		}),
		...(item.vectorKeyframes && { vectorKeyframes: migrateVectorKeyframes(item.vectorKeyframes) }),
		...(item.motionLayers && { motionLayers: migrateMotionLayers(item.motionLayers) }),
		...(item.speedRamp && { speedRamp: migrateSpeedRamp(item.speedRamp) })
	};
}

function migratePreset(preset: AnimationPreset): AnimationPreset {
	return {
		...preset,
		properties: preset.properties.map((property) => ({
			...property,
			keyframes: property.keyframes.map((keyframe) => migrateEntry(keyframe))
		})),
		...(preset.vectorProperties && {
			vectorProperties: preset.vectorProperties.map((property) => ({
				...property,
				keyframes: property.keyframes.map((keyframe) => migrateEntry(keyframe))
			}))
		}),
		...(preset.motionLayers && { motionLayers: migrateMotionLayers(preset.motionLayers) })
	};
}

export function migrateProjectEasings(project: Project): Project {
	return {
		...project,
		...(project.timeline && {
			timeline: {
				...project.timeline,
				items: project.timeline.items.map(migrateItem),
				compositions: project.timeline.compositions?.map((composition) => ({
					...composition,
					items: composition.items.map(migrateItem)
				}))
			}
		}),
		...(project.animationPresets && {
			animationPresets: project.animationPresets.map(migratePreset)
		})
	};
}
