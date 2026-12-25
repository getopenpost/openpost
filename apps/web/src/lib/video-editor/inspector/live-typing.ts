import { on } from 'svelte/events';
import type { Attachment } from 'svelte/attachments';
import { editorSession } from '../editor.svelte';
import { createPropertyGesture } from '../timeline/actions/property-gesture';

export interface LiveTypingOptions {
	/** The history entry one typing session records. */
	command: string;
	/** The writer for what the field edits now, without history; null while it is locked. */
	begin: () => ((text: string) => void) | null;
	/** Schedules autosave once typing ends with a change. */
	onedit: () => void;
}

/**
 * Text fields that show in the picture while someone types. A typing session runs from the first
 * key to leaving the field, or to the field going away, and is one undo step and one autosave.
 */
export function liveTyping(
	options: LiveTypingOptions
): Attachment<HTMLInputElement | HTMLTextAreaElement> {
	return (field) => {
		let write: ((text: string) => void) | null = null;
		const gesture = createPropertyGesture<string>({
			command: () => ({ type: options.command }),
			write: (text) => write?.(text),
			onedit: options.onedit
		});
		function end(): void {
			if (!write) return;
			gesture.oncommit(field.value);
			write = null;
		}
		const stopInput = on(field, 'input', () => {
			editorSession.markUserActivity();
			if (!write) {
				write = options.begin();
				if (!write) return;
				gesture.onbegin();
			}
			gesture.oninput(field.value);
		});
		const stopBlur = on(field, 'blur', end);
		// Escape gives the keys back to the timeline and keeps the text and the selection.
		const stopKeys = on(field, 'keydown', (event) => {
			if (event.key !== 'Escape' || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			field.blur();
		});
		return () => {
			stopInput();
			stopBlur();
			stopKeys();
			// Another clip was chosen while the field still had the focus.
			end();
		};
	};
}
