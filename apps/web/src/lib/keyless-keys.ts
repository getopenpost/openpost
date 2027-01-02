/**
 * Browsers and password managers fill a field by sending `keydown` and `keyup`
 * events that name no key. Nobody pressed anything, so they stop here and every
 * keyboard handler in the app can rely on `event.key`.
 */
export function installKeylessKeyFilter(target: EventTarget = window): () => void {
	const stopWithoutKey = (event: Event) => {
		if (!('key' in event) || event.key === undefined) event.stopImmediatePropagation();
	};
	target.addEventListener('keydown', stopWithoutKey, { capture: true });
	target.addEventListener('keyup', stopWithoutKey, { capture: true });
	return () => {
		target.removeEventListener('keydown', stopWithoutKey, { capture: true });
		target.removeEventListener('keyup', stopWithoutKey, { capture: true });
	};
}
