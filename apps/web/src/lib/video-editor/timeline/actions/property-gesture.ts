import type { ControlGestureCallbacks } from '$lib/components/editor-density/control-gesture';
import { commandHistory } from '../commands/command-store.svelte';
import { captureSnapshot, restoreSnapshot } from '../commands/snapshot.svelte';
import type { TimelineCommand, TimelineSnapshot } from '../commands/types';

export interface PropertyGestureOptions {
	/** The history entry this gesture records, read at commit time. */
	command: () => TimelineCommand;
	/**
	 * Writes `value` to the timeline without history: `phase` is 'input' while
	 * previewing (may be throttled) and 'commit' for the final value.
	 */
	write: (value: number, phase: 'input' | 'commit') => void;
	/** False while the target is locked or missing; the gesture then does nothing. */
	enabled?: () => boolean;
	/** Schedules autosave after a commit that changed the project. */
	onedit?: () => void;
}

/**
 * Inspector gesture on the timeline history: snapshot on begin, live writes
 * without history while dragging or typing, one undo entry and one autosave on
 * commit, exact restore on cancel. Pass the result to any editor-density
 * control (`NumberControl`, `SliderTrack`, `ScrubField` via its callbacks).
 */
export function createPropertyGesture(options: PropertyGestureOptions): ControlGestureCallbacks {
	let before: TimelineSnapshot | null = null;
	const enabled = () => options.enabled?.() ?? true;

	return {
		onbegin() {
			if (!enabled()) return;
			before ??= captureSnapshot();
		},
		oninput(value) {
			if (!enabled()) return;
			before ??= captureSnapshot();
			options.write(value, 'input');
		},
		oncommit(value) {
			if (!enabled()) {
				before = null;
				return;
			}
			const start = before ?? captureSnapshot();
			before = null;
			options.write(value, 'commit');
			if (commandHistory.addUndoEntry(options.command(), start)) options.onedit?.();
		},
		oncancel() {
			if (!before) return;
			const start = before;
			before = null;
			restoreSnapshot(start);
		}
	};
}
