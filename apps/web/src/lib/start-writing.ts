// The inline script in app.html puts a real text box on the first frame, so words typed before the
// app has loaded are kept. The composer takes them over once; every other page throws the box away.
// The words live only in that box: never in storage, the address or diagnostics.
// Keep the box id, the storage key and the stored shape aligned with that script.
const FIELD_ID = 'openpost-start-writing';
const PLACE_KEY = 'openpost-start-editor';

export interface StartWriting {
	text: string;
	caret: number;
	files: File[];
	/** The person is still in the box, or has not gone anywhere else. */
	focused: boolean;
}

function startField(): HTMLTextAreaElement | null {
	const field = document.getElementById(FIELD_ID);
	return field instanceof HTMLTextAreaElement ? field : null;
}

/** Words nobody has taken over yet, so a reload would lose them. */
export function hasStartWriting(): boolean {
	return Boolean(startField()?.value);
}

/** Hands over what was typed in one step, so no key falls between the box and the editor. */
export async function handOverStartWriting(
	accept: (writing: StartWriting) => boolean
): Promise<void> {
	const field = startField();
	if (!field) return;
	// Moving an unfinished composition would write its letters twice or drop them.
	while (window.openPostStart?.composing)
		await new Promise<void>((resolve) =>
			field.addEventListener('compositionend', () => setTimeout(resolve), { once: true })
		);
	if (!field.isConnected) return;
	const active = document.activeElement;
	const accepted = accept({
		text: field.value,
		caret: field.selectionEnd,
		files: window.openPostStart?.files ?? [],
		focused: active === field || active === document.body || !active
	});
	if (accepted) dropStartWriting();
}

export function dropStartWriting(): void {
	startField()?.remove();
	delete document.documentElement.dataset.startWriting;
	window.openPostStart = undefined;
}

/** Steps aside for a page that explains why the app cannot continue, and comes back with its words. */
export function setStartWritingHidden(hidden: boolean): void {
	const field = startField();
	if (!field || field.hidden === hidden) return;
	field.hidden = hidden;
	if (!hidden) field.focus({ preventScroll: true });
}

/** Where the first post sits, so the next start puts its box in the same place. */
export function rememberStartPlace(editor: HTMLElement, placeholder: string): void {
	const { left, top, width } = editor.getBoundingClientRect();
	if (!width) return;
	const { fontFamily, fontSize, lineHeight, letterSpacing, padding } = getComputedStyle(editor);
	try {
		localStorage.setItem(
			PLACE_KEY,
			JSON.stringify({
				window: window.innerWidth,
				placeholder,
				style: {
					left: `${left}px`,
					top: `${top}px`,
					width: `${width}px`,
					fontFamily,
					fontSize,
					lineHeight,
					letterSpacing,
					padding
				}
			})
		);
	} catch {
		// Without storage the box keeps its usual place.
	}
}

/** The first read of the app, which app.html starts beside the downloads. It answers once. */
export function takeStartBootstrap(
	preferredWorkspaceId: string | null | undefined
): (() => Promise<Response>) | undefined {
	if (typeof window === 'undefined') return undefined;
	const started = window.openPostBootstrap;
	window.openPostBootstrap = undefined;
	if (!started || started.workspace !== preferredWorkspaceId) return undefined;
	return () => started.response;
}
