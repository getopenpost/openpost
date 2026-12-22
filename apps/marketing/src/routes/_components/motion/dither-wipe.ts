import { gradientMask } from '@openpost/dither/paint';

/**
 * The page's own transition: content prints in through a patterned edge instead of a fade. The edge
 * moves in whole pattern tiles, so marks switch on in place rather than sliding.
 */
const EDGE = 128;
const TILE = 8;
export type WipePattern = 'bayer' | 'lines' | 'dots' | 'hatch' | 'columns';

/** A strip that is solid at the top and empty at the bottom, in one of the page's print patterns. */
function strip(pattern: Exclude<WipePattern, 'bayer'>): [mask: string, width: number] {
	let width = 16;
	let marks = '';
	const box = (x: number, y: number, w: number, h: number) => {
		marks += `M${x} ${y}h${w}v${h}h${-w}z`;
	};
	if (pattern === 'lines') {
		width = 8;
		for (let y = 0; y < EDGE; y += 8)
			box(0, y, width, Math.max(1, Math.round(8 - (7.5 * y) / EDGE)));
	} else if (pattern === 'dots') {
		for (let row = 0; row <= EDGE / 8; row++) {
			const r = 11.5 * (1 - row / (EDGE / 8 + 1));
			for (let x = row % 2 ? 8 : 0; x <= width; x += 16)
				marks += `M${x - r} ${row * 8}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0z`;
		}
	} else if (pattern === 'hatch') {
		for (let y = 0; y < EDGE; y += 2) {
			const length = Math.round(16 * (1 - y / EDGE));
			box(y % 16, y, length, 2);
			box((y % 16) - 16, y, length, 2);
		}
	} else {
		width = 96;
		for (let column = 0; column < 12; column++) {
			const drop = (column * 0.618) % 1;
			box(column * 8, 0, 8, Math.round((0.1 + 0.62 * drop) * 16) * 8);
			box(column * 8, Math.round((0.3 + 0.62 * drop) * 16) * 8, 8, 8);
		}
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${EDGE}"><path d="${marks}"/></svg>`;
	return [`url("data:image/svg+xml,${encodeURIComponent(svg)}")`, width];
}
const strips = new Map<WipePattern, [mask: string, width: number]>();
function stripOf(pattern: WipePattern) {
	let made = strips.get(pattern);
	if (!made) {
		made =
			pattern === 'bayer'
				? [gradientMask({ length: EDGE, direction: 'up', kind: 'button' }), TILE]
				: strip(pattern);
		strips.set(pattern, made);
	}
	return made;
}

/** Shows the top `progress` share of `node`. 1 removes the mask, so settled content costs nothing. */
export function paintWipe(
	node: HTMLElement,
	progress: number,
	pattern: WipePattern = 'bayer',
	height = node.offsetHeight
) {
	const style = node.style;
	if (progress >= 1) {
		if (style.maskImage) {
			for (const name of ['image', 'size', 'position', 'repeat'])
				style.removeProperty(`mask-${name}`);
		}
		return;
	}
	const [mask, width] = stripOf(pattern);
	if (!style.maskImage) {
		style.maskImage = `linear-gradient(#000 0 0), ${mask}`;
		style.maskRepeat = 'no-repeat, repeat-x';
	}
	const y = Math.round((Math.max(0, progress) * (height + EDGE) - EDGE) / (TILE * 2)) * TILE * 2;
	style.maskSize = `100% ${Math.max(0, y)}px, ${width}px ${EDGE}px`;
	style.maskPosition = `0 0, 0 ${y}px`;
}
