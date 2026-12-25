import type { ControlGestureCallbacks } from '#lib/components/editor-density/control-gesture.ts';
import { commandHistory } from '../commands/command-store.svelte';
import { captureSnapshot, restoreSnapshot } from '../commands/snapshot.svelte';
import type { TimelineCommand, TimelineSnapshot } from '../commands/types';

export interface PropertyGestureOptions<Value = number> {
	/** The history entry this gesture records, read at commit time. */
	command: () => TimelineCommand;
	/**
	 * Writes `value` to the timeline without history: `phase` is 'input' while
	 * previewing (may be throttled) and 'commit' for the final value.
	 */
	write: (value: Value, phase: 'input' | 'commit', baseline?: TimelineSnapshot) => void;
	/** False while the target is locked or missing; the gesture then does nothing. */
	enabled?: () => boolean;
	/** Schedules autosave after a commit that changed the project. */
	onedit?: () => void;
}

/**
 * Inspector gesture on the timeline history: snapshot on begin, live writes
 * without history while dragging or typing, one undo entry and one autosave on
 * commit, exact restore on cancel. Pass the result to any editor-density
 * control (`NumberControl`, `SliderRow`, `ScrubField` via its callbacks).
 */
export function createPropertyGesture<Value = number>(
	options: PropertyGestureOptions<Value>
): Required<ControlGestureCallbacks<Value>> {
	let before: TimelineSnapshot | null = null;
	// Live writes coalesce to one per animation frame: pointers can report
	// several moves per frame, and each write fans out through the timeline.
	let pending: Value | null = null;
	let frame: number | null = null;
	const enabled = () => options.enabled?.() ?? true;

	function dropPending(): void {
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;
		pending = null;
	}

	function flush(): void {
		frame = null;
		if (pending === null || !before) return;
		const value = pending;
		pending = null;
		options.write(value, 'input', before);
	}

	return {
		onbegin() {
			if (!enabled()) return;
			before ??= captureSnapshot();
		},
		oninput(value) {
			if (!enabled()) return;
			before ??= captureSnapshot();
			pending = value;
			frame ??= requestAnimationFrame(flush);
		},
		oncommit(value) {
			dropPending();
			if (!enabled()) {
				before = null;
				return;
			}
			const start = before ?? captureSnapshot();
			before = null;
			options.write(value, 'commit', start);
			if (commandHistory.addUndoEntry(options.command(), start)) options.onedit?.();
		},
		oncancel() {
			dropPending();
			if (!before) return;
			const start = before;
			before = null;
			restoreSnapshot(start);
		}
	};
}
