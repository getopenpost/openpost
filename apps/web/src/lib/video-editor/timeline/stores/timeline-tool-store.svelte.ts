/*
 * The active timeline tool. Select is the default; the others are explicit
 * modes the toolbar shows with a hint chip, and Escape returns to Select.
 * Keyboard move mode is a separate explicit state for one focused clip.
 */
import { editPreviewStore } from '../../preview/edit-preview-store.svelte';

export type TimelineTool = 'select' | 'razor' | 'slip' | 'slide' | 'rate-stretch' | 'track-push';
export type TrimTool = Extract<TimelineTool, 'slip' | 'slide' | 'rate-stretch' | 'track-push'>;
export const TRIM_TOOLS: readonly TrimTool[] = ['slip', 'slide', 'rate-stretch', 'track-push'];

export function isTrimTool(tool: TimelineTool): tool is TrimTool {
	return tool !== 'select' && tool !== 'razor';
}

class TimelineToolState {
	tool = $state<TimelineTool>('select');
	/** The clip being moved with the keyboard, entered explicitly with Enter. */
	keyboardMoveItemId = $state<string | null>(null);

	set(tool: TimelineTool): void {
		if (this.tool === tool) return;
		this.tool = tool;
		editPreviewStore.clear();
	}

	/** Pressing a tool's shortcut again returns to Select. */
	toggle(tool: TimelineTool): void {
		this.set(this.tool === tool ? 'select' : tool);
	}
}

export const timelineTool = new TimelineToolState();
