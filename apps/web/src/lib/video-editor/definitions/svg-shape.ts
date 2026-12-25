/*
 * Reads the outlines of an SVG file. Only path data is kept, so nothing else
 * the file holds can come along. A drawing that needs more than outlines is
 * turned into a picture instead.
 */
import type { ShapeSource } from './types';

const number = (element: Element, name: string) =>
	Number.parseFloat(element.getAttribute(name) ?? '0') || 0;

function ellipse(cx: number, cy: number, rx: number, ry: number): string {
	return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;
}

/** Path data of one element, or null when it draws something a path cannot say. */
function outline(element: Element): string | null {
	const read = (name: string) => number(element, name);
	switch (element.localName) {
		case 'path':
			return element.getAttribute('d');
		case 'rect':
			return read('rx') || read('ry')
				? null
				: `M${read('x')} ${read('y')}h${read('width')}v${read('height')}h${-read('width')}Z`;
		case 'circle':
			return ellipse(read('cx'), read('cy'), read('r'), read('r'));
		case 'ellipse':
			return ellipse(read('cx'), read('cy'), read('rx'), read('ry'));
		case 'polygon':
			return `M${element.getAttribute('points')?.trim()}Z`;
		default:
			return null;
	}
}

/** Moved, cut or drawn as lines: filling the bare path would show another shape. */
const NOT_AN_OUTLINE = '[transform],[clip-path],[mask],[fill="none"],[stroke]:not([stroke="none"])';
const LINE_STYLE = /fill:\s*none|stroke:\s*(?!none)[^\s;]/;
const DRAWS = 'path,rect,circle,ellipse,polygon,polyline,line,text,image,use,foreignObject';

export function svgOutlines(text: string): Extract<ShapeSource, { type: 'path' }> | null {
	const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
	if (root.localName !== 'svg') return null;
	const box = (root.getAttribute('viewBox') ?? '')
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	const [x, y, width, height] =
		box.length === 4 && box.every(Number.isFinite)
			? box
			: [0, 0, number(root, 'width'), number(root, 'height')];
	const viewBox: [number, number, number, number] = [x!, y!, width!, height!];
	const drawn = [...root.querySelectorAll(DRAWS)].filter(
		(element) => !element.closest('defs,clipPath,mask,symbol')
	);
	const beyondOutlines =
		root.matches(NOT_AN_OUTLINE) ||
		root.querySelector(NOT_AN_OUTLINE) ||
		[...root.querySelectorAll('[style],style'), root].some((element) =>
			LINE_STYLE.test(element.getAttribute('style') ?? element.textContent)
		);
	const paths = drawn.map(outline).filter((path) => path !== null);
	const whole = drawn.length > 0 && paths.length === drawn.length;
	return !whole || beyondOutlines || viewBox[2] <= 0 || viewBox[3] <= 0
		? null
		: { type: 'path', viewBox, paths };
}

/** An SVG drawn as an image, which cannot run scripts or load anything. */
export async function svgPicture(text: string): Promise<Blob> {
	const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		const scale = 1024 / Math.max(image.naturalWidth || 1, image.naturalHeight || 1);
		const canvas = new OffscreenCanvas(
			Math.max(1, Math.round((image.naturalWidth || 1) * scale)),
			Math.max(1, Math.round((image.naturalHeight || 1) * scale))
		);
		canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
		return await canvas.convertToBlob({ type: 'image/png' });
	} finally {
		URL.revokeObjectURL(url);
	}
}
