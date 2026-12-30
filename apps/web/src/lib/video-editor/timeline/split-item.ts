/** Cut one clip in two without changing what either half shows or plays. */
import { sliceClipFades } from '../media/clip-fades';
import type { TimelineItem } from '../project/types';
import { shiftAnimation } from './local-animation';
import { hasVariableSpeed, variableSpeedSplitBoundaries } from './source-time-map';
import { calculateSplitSourceBoundaries } from './utils/source-calculations';
import { calculateTrimSourceUpdate } from './utils/trim-utils';

export interface SplitHalves {
	/** Keeps the clip's id. */
	left: TimelineItem;
	right: TimelineItem;
}

/** `relative` is the cut in frames from the clip's start. Null when it is not inside the clip. */
export function splitTimelineItem(
	item: TimelineItem,
	relative: number,
	fps: number
): SplitHalves | null {
	if (relative <= 0 || relative >= item.durationInFrames) return null;
	const rightDuration = item.durationInFrames - relative;
	const right: TimelineItem = {
		...item,
		id: crypto.randomUUID(),
		originId: item.originId ?? item.id,
		from: item.from + relative,
		durationInFrames: rightDuration,
		...sliceClipFades(item, relative, item.durationInFrames, fps),
		...shiftAnimation(item, relative)
	};
	// Both halves carry the original's lineage so downstream range-removal
	// can identify every piece of the clip that was edited.
	const left: TimelineItem = {
		...item,
		...sliceClipFades(item, 0, relative, fps),
		durationInFrames: relative,
		originId: item.originId ?? right.originId
	};
	if (item.textMotion) {
		// The entrance belongs to the first half and the exit to the second.
		const { in: entrance, out: exit, loop } = item.textMotion;
		left.textMotion = {
			...(entrance && { in: entrance }),
			...(loop && { loop })
		};
		right.textMotion = { ...(exit && { out: exit }), ...(loop && { loop }) };
	}
	if (item.type === 'video' || item.type === 'audio' || item.type === 'composition') {
		const boundaries = hasVariableSpeed(item)
			? variableSpeedSplitBoundaries(item, relative, fps)
			: calculateSplitSourceBoundaries(
					item.sourceStart ?? 0,
					relative,
					rightDuration,
					item.speed ?? 1,
					fps,
					item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps,
					item.isReversed,
					item.sourceEnd
				);
		left.sourceStart = boundaries.left.sourceStart;
		left.sourceEnd = boundaries.left.sourceEnd;
		right.sourceStart = boundaries.right.sourceStart;
		right.sourceEnd = boundaries.right.sourceEnd;
	} else if (item.type === 'image') {
		Object.assign(right, calculateTrimSourceUpdate(item, 'start', relative, rightDuration, fps));
	} else if (item.type === 'lottie') {
		right.lottiePhaseOffset = (item.lottiePhaseOffset ?? 0) + relative;
	}
	return { left, right };
}
