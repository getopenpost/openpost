/**
 * Marks the document while a phone's on-screen keyboard is open, so layouts can give the
 * screen to the field being edited. `html[data-keyboard-open]` is set while a text field
 * has focus and the visual viewport has lost at least a keyboard's height. Browser bars
 * that collapse or expand change the height far less than that.
 */
const KEYBOARD_MIN_HEIGHT = 150;

type KeyboardViewport = Pick<VisualViewport, 'width' | 'height'> & EventTarget;

function editsText(element: Element | null) {
	if (!(element instanceof HTMLElement)) return false;
	if (element.isContentEditable) return true;
	if (element instanceof HTMLTextAreaElement) return !element.readOnly;
	if (!(element instanceof HTMLInputElement) || element.readOnly) return false;
	return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(element.type);
}

export function trackOnScreenKeyboard(
	viewport: KeyboardViewport | null = window.visualViewport,
	document: Document = window.document
): () => void {
	if (!viewport) return () => {};
	const root = document.documentElement;
	let width = viewport.width;
	// The tallest viewport seen at this width is the screen without a keyboard.
	let fullHeight = viewport.height;

	const update = () => {
		if (Math.abs(viewport.width - width) > 1) {
			width = viewport.width;
			fullHeight = viewport.height;
		}
		fullHeight = Math.max(fullHeight, viewport.height);
		const open =
			editsText(document.activeElement) && fullHeight - viewport.height >= KEYBOARD_MIN_HEIGHT;
		root.toggleAttribute('data-keyboard-open', open);
	};
	// Focus leaves before the next element takes it, so read the result after both events.
	const updateAfterFocus = () => queueMicrotask(update);

	viewport.addEventListener('resize', update);
	document.addEventListener('focusin', updateAfterFocus);
	document.addEventListener('focusout', updateAfterFocus);
	update();
	return () => {
		viewport.removeEventListener('resize', update);
		document.removeEventListener('focusin', updateAfterFocus);
		document.removeEventListener('focusout', updateAfterFocus);
		root.removeAttribute('data-keyboard-open');
	};
}
