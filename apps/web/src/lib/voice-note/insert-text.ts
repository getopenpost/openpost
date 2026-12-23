/** What goes before and after spoken words so they do not run into the text around them. */
function room(before: string, spoken: string, after: string): string {
	const start = before && !/[\s([{“‘«]$/u.test(before) ? ' ' : '';
	const end = after && !/^[\s.,;:!?)\]}”’»]/u.test(after) ? ' ' : '';
	return start + spoken + end;
}

/** The text to put in place of a range, and where the spoken words are in the result. */
export function placeSpoken(text: string, spoken: string, range: { start: number; end: number }) {
	const inserted = room(text.slice(0, range.start), spoken, text.slice(range.end));
	const start = range.start + inserted.indexOf(spoken);
	return { inserted, spoken: { start, end: start + spoken.length } };
}

/** Puts words at a text field's caret as one undo step, and selects them. */
export function insertIntoField(field: HTMLTextAreaElement | null, spoken: string): boolean {
	if (!field?.isConnected || field.readOnly || field.disabled) return false;
	const range = { start: field.selectionStart, end: field.selectionEnd };
	const placed = placeSpoken(field.value, spoken, range);
	field.focus();
	field.setSelectionRange(range.start, range.end);
	// Deprecated, and still the only edit that the field's own undo knows about.
	if (!document.execCommand('insertText', false, placed.inserted)) {
		field.setRangeText(placed.inserted, range.start, range.end, 'end');
		field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
	}
	field.setSelectionRange(placed.spoken.start, placed.spoken.end);
	return true;
}
