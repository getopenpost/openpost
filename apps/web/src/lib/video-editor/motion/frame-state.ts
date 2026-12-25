/**
 * Symbol-attached per-frame motion evaluation (stabilization pose and active
 * hide areas) shared across Preview, Canvas Export, and Memory Compositor.
 */
import type { TimelineItem } from '../project/types';
import { frameToSourceSeconds } from '../media/render-plan';
import { isActiveStabilizationPose, stabilizationPoseAtFrame } from './stabilize-math';
import { resolveHideAreasAtTime } from './hide-render';
import type { ResolvedHideArea, StabilizationPose } from './types';

export interface EvaluatedMotionFrame {
	stabilization: StabilizationPose | null;
	hideAreas: ResolvedHideArea[];
}

const evaluatedMotion = Symbol('motionFrame');
export type MotionVisualItem = TimelineItem & { [evaluatedMotion]?: EvaluatedMotionFrame };

export function motionFrameOf(item: MotionVisualItem): EvaluatedMotionFrame | undefined {
	return item[evaluatedMotion];
}

export function hasMotionProcessing(item: TimelineItem): boolean {
	return Boolean(
		item.stabilization?.enabled || item.hideAreas?.some((area) => area.enabled !== false)
	);
}

/**
 * Evaluate stabilization and active hide areas for `item` at timeline `frame`,
 * attaching them via a non-enumerable symbol so serialization is unaffected.
 */
export function evaluateMotionFrame(
	item: TimelineItem,
	frame: number,
	fps: number,
	stabilizationOverride?: { strength: number; lock: boolean }
): MotionVisualItem {
	const hasStab = Boolean(item.stabilization?.enabled && item.stabilization.track);
	const hasHide = Boolean(item.hideAreas?.some((area) => area.enabled !== false));
	if (!hasStab && !hasHide) return item;

	const pose = hasStab ? stabilizationPoseAtFrame(item, frame, fps, stabilizationOverride) : null;
	const sourceTime = frameToSourceSeconds(item, frame, fps);
	const hideAreas = hasHide ? resolveHideAreasAtTime(item.hideAreas, sourceTime) : [];

	const activePose = isActiveStabilizationPose(pose) ? pose : null;
	if (!activePose && hideAreas.length === 0) return item;

	return {
		...item,
		[evaluatedMotion]: {
			stabilization: activePose,
			hideAreas
		}
	};
}
