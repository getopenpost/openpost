import { imageEditorTextFontFamily } from './fonts';
import { textGraphemes } from './text-runs';
import { isEditableFabricText, type EditableFabricText, type FabricModule } from './fabric-types';
import type { ImageEditorTextValue } from './types';

export function textStyle(text: ImageEditorTextValue) {
	return {
		fontFamily: imageEditorTextFontFamily(text),
		fontWeight: text.font_weight,
		fontStyle: text.font_style,
		underline: text.underline,
		linethrough: text.strike,
		splitByGrapheme: text.wrap === 'character',
		fontSize: text.font_size,
		fill: text.color,
		textAlign: text.align,
		lineHeight: text.line_height,
		charSpacing: text.letter_spacing * 10,
		stroke: text.stroke_color,
		strokeWidth: text.stroke_width,
		backgroundColor: text.highlight_color
	};
}

export function applyTextRuns(target: EditableFabricText, value: ImageEditorTextValue): void {
	// Refresh Fabric's unwrapped lines before translating grapheme offsets to style positions.
	if (value.runs?.length) target.initDimensions();
	const styles: EditableFabricText['styles'] = {};
	const graphemes = textGraphemes(value.text);
	for (const run of value.runs ?? []) {
		for (let index = run.start; index < run.end && index < graphemes.length; index++) {
			if (graphemes[index] === '\n' || graphemes[index] === '\r\n') continue;
			const { lineIndex, charIndex } = target.get2DCursorLocation(index, true);
			const style = (styles[lineIndex] ??= {});
			const characterStyle: EditableFabricText['styles'][number][number] = {};
			if (run.font_weight !== undefined) characterStyle.fontWeight = run.font_weight;
			if (run.font_style !== undefined) characterStyle.fontStyle = run.font_style;
			if (run.underline !== undefined) characterStyle.underline = run.underline;
			if (run.color !== undefined) characterStyle.fill = run.color;
			style[charIndex] = characterStyle;
		}
	}
	target.styles = styles;
	target.initDimensions();
}

/** Lays text out as the canvas does. `width` grows when one word is wider than the box. */
export function measureImageEditorText(
	fabric: Pick<FabricModule, 'Textbox'>,
	text: ImageEditorTextValue,
	width: number
) {
	const box = new fabric.Textbox(text.text, { width, ...textStyle(text) });
	if (isEditableFabricText(box)) applyTextRuns(box, text);
	const lines = box.textLines.map((_, index) => box.getLineWidth(index));
	return { width: box.width, height: box.calcTextHeight(), ink: Math.max(0, ...lines) };
}

export function curvedTextContent(text: string): string {
	return text.replace(/\r\n?|\n/g, ' ');
}
