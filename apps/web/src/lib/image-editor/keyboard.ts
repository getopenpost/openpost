export function editableTarget(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	);
}

export function ignoreEditorKey(event: KeyboardEvent): boolean {
	return (
		event.defaultPrevented ||
		event.isComposing ||
		event.keyCode === 229 ||
		(event.target instanceof Element &&
			Boolean(event.target.closest('[role="dialog"], [role="alertdialog"], dialog')))
	);
}
