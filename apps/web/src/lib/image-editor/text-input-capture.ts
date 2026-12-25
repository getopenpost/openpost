import type { EditableFabricText, FabricObject } from './fabric-types';
import { textGraphemeOffset, type ImageEditorTextEdit } from './text-runs';

/** Reads what a keystroke replaced from Fabric's hidden input, so styled runs move with the text. */
export class TextInputCapture {
	private listeners: AbortController | null = null;
	private target: EditableFabricText | null = null;
	private edit: ImageEditorTextEdit | undefined;
	private composition: { start: number; end: number } | null = null;

	start(target: EditableFabricText): void {
		this.stop();
		const textarea = target.hiddenTextarea;
		if (!textarea) return;
		this.target = target;
		this.listeners = new AbortController();
		const { signal } = this.listeners;
		const caret = (offset: number) => textGraphemeOffset(textarea.value, offset);
		textarea.addEventListener(
			'beforeinput',
			({ inputType }) => {
				const composing = inputType === 'insertCompositionText' ? this.composition : null;
				this.edit = {
					start: composing ? composing.start : caret(textarea.selectionStart),
					end: composing ? composing.end : caret(textarea.selectionEnd),
					inputType,
					previousText: textarea.value
				};
			},
			{ signal }
		);
		textarea.addEventListener(
			'input',
			() => {
				if (this.composition) this.composition.end = caret(textarea.selectionEnd);
			},
			{ signal }
		);
		textarea.addEventListener(
			'compositionstart',
			() => {
				const start = caret(textarea.selectionStart);
				this.composition = { start, end: start };
			},
			{ signal }
		);
		textarea.addEventListener('compositionend', () => (this.composition = null), { signal });
	}

	/** The edit behind the text Fabric just reported. */
	take(target: EditableFabricText): ImageEditorTextEdit | undefined {
		const edit = this.target === target ? this.edit : undefined;
		this.edit = undefined;
		return edit;
	}

	/** Someone else replaced the text, so offsets into the old one mean nothing. */
	forget(target: FabricObject): void {
		if (this.target !== target) return;
		this.edit = undefined;
		this.composition = null;
	}

	stop(): void {
		this.listeners?.abort();
		this.listeners = null;
		this.target = null;
		this.edit = undefined;
		this.composition = null;
	}
}
