/**
 * The canvas of the open project's active sequence: the root project canvas,
 * or the canvas of an open composite (motion) composition. The inspector's
 * canvas panel and Project settings both edit it through these helpers, so
 * every change goes through one undoable command path.
 */
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { updateCompositeCompositionCanvas } from '../sequences/sequence-actions';
import { updateProjectCanvas, type ProjectCanvasPatch } from './canvas-settings';
import { MIN_PROJECT_HEIGHT, MIN_PROJECT_WIDTH } from './project-presets';
import type { ProjectResolution } from './types';

export const DEFAULT_CANVAS_BACKGROUND = '#000000';

export interface ActiveCanvas extends ProjectResolution {
	/** Set when a composite composition is open instead of the root sequence. */
	compositeId: string | null;
	minimumWidth: number;
	minimumHeight: number;
}

export function activeCanvas(): ActiveCanvas {
	const active = sequenceStore.activeSequence;
	if (active?.editorKind === 'composite-2d') {
		return {
			width: active.width,
			height: active.height,
			fps: active.fps,
			backgroundColor: active.backgroundColor,
			compositeId: active.id,
			minimumWidth: 1,
			minimumHeight: 1
		};
	}
	return {
		...sequenceStore.rootResolution,
		compositeId: null,
		minimumWidth: MIN_PROJECT_WIDTH,
		minimumHeight: MIN_PROJECT_HEIGHT
	};
}

/** Apply a canvas change to the active sequence. Returns false when nothing changed or it was invalid. */
export function updateActiveCanvas(patch: ProjectCanvasPatch): boolean {
	const { compositeId } = activeCanvas();
	return compositeId
		? updateCompositeCompositionCanvas(compositeId, patch)
		: updateProjectCanvas(patch);
}
