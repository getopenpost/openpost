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

/** Fabric keeps this share of a line's height under its baseline. */
const BELOW_BASELINE = 0.222;

/** Lays text out as the canvas does. `width` grows when one word is wider than the box. */
export function measureImageEditorText(
	fabric: Pick<FabricModule, 'Textbox'>,
	text: ImageEditorTextValue,
	width: number
) {
	const box = new fabric.Textbox(text.text, { width, ...textStyle(text) });
	if (isEditableFabricText(box)) applyTextRuns(box, text);
	const lines = box.textLines.map((_, index) => box.getLineWidth(index));
	return {
		width: box.width,
		height: box.calcTextHeight(),
		ink: Math.max(0, ...lines),
		lines: lines.length,
		letters: () => letterRows(box, text)
	};
}

/** The rows the letters themselves take, without the empty space a line keeps over and under them. */
function letterRows(box: InstanceType<FabricModule['Textbox']>, text: ImageEditorTextValue) {
	const all = { top: 0, bottom: box.calcTextHeight() };
	const context = globalThis.document.createElement('canvas').getContext('2d');
	if (!context) return all;
	context.font = `${text.font_style} ${text.font_weight} ${text.font_size}px "${imageEditorTextFontFamily(text)}"`;
	let start = 0;
	let top = Infinity;
	let bottom = -Infinity;
	for (const [index, line] of box.textLines.entries()) {
		const height = box.getHeightOfLine(index);
		if (line.trim()) {
			const baseline = start + (height / text.line_height) * (1 - BELOW_BASELINE);
			const letters = context.measureText(line);
			top = Math.min(top, baseline - letters.actualBoundingBoxAscent);
			bottom = Math.max(bottom, baseline + letters.actualBoundingBoxDescent);
		}
		start += height;
	}
	return top < bottom ? { top, bottom } : all;
}

export function curvedTextContent(text: string): string {
	return text.replace(/\r\n?|\n/g, ' ');
}
