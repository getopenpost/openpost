/**
 * Transient UI session state for Steady live preview, Follow box drawing / lost
 * frame recovery, and Hide box drawing on the preview monitor.
 */
import type { HideAreaMode, HideAreaShape, LostTimeRange, NormalizedBox } from './types';

export type MotionBoxMode =
	| {
			kind: 'follow';
			itemId: string;
			/** When fixing a lost segment, tracking restarts from this frame forward. */
			resumeFromFrame?: number;
	  }
	| {
			kind: 'hide';
			itemId: string;
			hideAreaId?: string;
			mode?: HideAreaMode;
			shape?: HideAreaShape;
			follow?: boolean;
			resumeFromTime?: number;
	  };

export interface FollowSessionSummary {
	sourceItemId: string;
	box: NormalizedBox;
	anchorFrame: number;
	targetItemIds: string[];
	createZoom: boolean;
	lostRanges: LostTimeRange[];
}

export interface StabilizeLivePreview {
	itemId: string;
	strength: number;
	lock: boolean;
}

class MotionSession {
	boxMode = $state<MotionBoxMode | null>(null);
	/** Drawn box waiting in the Follow section before pressing Follow. */
	drawnFollowBox = $state<{ itemId: string; box: NormalizedBox; anchorFrame: number } | null>(null);
	/** Live preview override while dragging the Steady strength slider. */
	stabilizePreview = $state<StabilizeLivePreview | null>(null);
	/** Most recent Follow run, used to list lost frames with Jump and Fix controls. */
	lastFollow = $state<FollowSessionSummary | null>(null);
	/** Whether to draw the crop frame guide on preview while editing Steady. */
	showCropGuide = $state(false);
	busyItemId = $state<string | null>(null);
	errorMessage = $state('');

	reset(): void {
		this.boxMode = null;
		this.drawnFollowBox = null;
		this.stabilizePreview = null;
		this.lastFollow = null;
		this.showCropGuide = false;
		this.busyItemId = null;
		this.errorMessage = '';
	}
}

export const motionSession = new MotionSession();
