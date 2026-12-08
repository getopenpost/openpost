/** Framework-free keyframe clipboard paste planning. */

import type {
	EasingConfig,
	EasingType,
	KeyframeProperty,
	SpatialBezierTangents,
	TimelineItem
} from '#lib/video-editor/project/types.ts';
import type {
	KeyframeClipboard,
	KeyframeClipboardEntry
} from './stores/keyframe-selection-store.svelte';
import type { BlockedFrameRange } from './keyframe-retime';

export interface KeyframeInsert {
	property: KeyframeProperty;
	frame: number;
	value: number;
	easing?: EasingType;
	easingConfig?: EasingConfig;
	vectorGroupId?: string;
	spatial?: SpatialBezierTangents;
}

export interface KeyframePastePlan {
	inserts: KeyframeInsert[];
	skippedUnsupported: number;
	skippedBlocked: number;
	scaleBase?: KeyframeClipboard['scaleBase'];
}

export function buildKeyframePastePlan({
	clipboard,
	item,
	anchorFrame,
	availableProperties,
	blockedRanges
}: {
	clipboard: KeyframeClipboard;
	item: TimelineItem;
	anchorFrame: number;
	availableProperties: readonly KeyframeProperty[];
	blockedRanges: readonly BlockedFrameRange[];
}): KeyframePastePlan {
	const inserts: KeyframeInsert[] = [];
	let skippedUnsupported = 0;
	let skippedBlocked = 0;
	for (const keyframe of clipboard.keyframes) {
		if (!availableProperties.includes(keyframe.property)) {
			skippedUnsupported++;
			continue;
		}
		const frame = Math.max(
			0,
			Math.min(item.durationInFrames - 1, Math.round(anchorFrame + keyframe.frame))
		);
		if (blockedRanges.some((range) => frame >= range.start && frame < range.end)) {
			skippedBlocked++;
			continue;
		}
		inserts.push(clipboardEntryToInsert(keyframe, frame));
	}
	return {
		inserts,
		skippedUnsupported,
		skippedBlocked,
		...(clipboard.sourceItemId === item.id &&
			clipboard.scaleBase &&
			inserts.some(
				(insert) =>
					insert.vectorGroupId && (insert.property === 'width' || insert.property === 'height')
			) && { scaleBase: clipboard.scaleBase })
	};
}

function clipboardEntryToInsert(entry: KeyframeClipboardEntry, frame: number): KeyframeInsert {
	return {
		property: entry.property,
		frame,
		value: entry.value,
		easing: entry.easing,
		...(entry.vectorGroupId && { vectorGroupId: entry.vectorGroupId }),
		...(entry.spatial && {
			spatial: {
				...entry.spatial,
				inTangent: { ...entry.spatial.inTangent },
				outTangent: { ...entry.spatial.outTangent }
			}
		}),
		...(entry.easingConfig && {
			easingConfig: {
				...entry.easingConfig,
				...(entry.easingConfig.bezier && { bezier: { ...entry.easingConfig.bezier } }),
				...(entry.easingConfig.spring && { spring: { ...entry.easingConfig.spring } })
			}
		})
	};
}
