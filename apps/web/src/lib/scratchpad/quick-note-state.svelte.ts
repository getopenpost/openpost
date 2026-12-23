/** The shell's quick note. What was typed stays here when it closes without saving. */
export const quickNote = $state({ open: false, text: '', speak: false });

/** Opens the quick note already listening. */
export function speakQuickNote() {
	quickNote.speak = true;
	quickNote.open = true;
}
