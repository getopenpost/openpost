export async function writeClipboardText(value: string): Promise<void> {
	try {
		const clipboard = globalThis.navigator?.clipboard;
		if (clipboard?.writeText) {
			await clipboard.writeText(value);
			return;
		}
	} catch {
		// Reading clipboard itself can throw when permissions are blocked.
	}

	const document = globalThis.document;
	if (!document?.body) throw new Error('Clipboard unavailable');
	const textarea = document.createElement('textarea');
	textarea.value = value;
	textarea.setAttribute('readonly', '');
	textarea.style.position = 'fixed';
	textarea.style.top = '0';
	textarea.style.left = '-9999px';
	textarea.style.opacity = '0';
	const previous = document.activeElement;
	document.body.appendChild(textarea);
	try {
		textarea.select();
		if (!document.execCommand?.('copy')) throw new Error('Clipboard unavailable');
	} finally {
		textarea.remove();
		if (canFocus(previous)) previous.focus({ preventScroll: true });
	}
}

function canFocus(element: Element | null): element is HTMLElement | SVGElement {
	return !!element && 'focus' in element && typeof element.focus === 'function';
}
