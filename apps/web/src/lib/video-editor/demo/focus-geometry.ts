import type {
	DemoPoint,
	DemoRegion,
	DemoScreen,
	TimelineItem,
	ItemTransform
} from '../project/types.ts';
import { resolveCrop } from '../media/crop-layout.ts';
export const unit = (n: number) => Math.max(0, Math.min(1, n));
export interface Geometry {
	width: number;
	height: number;
	sourceWidth: number;
	sourceHeight: number;
	crop: DemoRegion;
	framing: DemoScreen['framing'];
}
export function geometry(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	sourceWidth = item.sourceWidth ?? canvasWidth,
	sourceHeight = item.sourceHeight ?? canvasHeight
): Geometry {
	const fit = Math.min(canvasWidth / sourceWidth, canvasHeight / sourceHeight);
	const { left: x, top: y, right, bottom } = resolveCrop(item.crop);
	return {
		width: item.transform?.width ?? sourceWidth * fit,
		height: item.transform?.height ?? sourceHeight * fit,
		sourceWidth,
		sourceHeight,
		crop: { x, y, width: 1 - x - right, height: 1 - y - bottom },
		framing: item.demo?.role === 'screen' ? item.demo.framing : 'fit'
	};
}
function dimensions(g: Geometry, zoom: number) {
	const w = g.sourceWidth * g.crop.width,
		h = g.sourceHeight * g.crop.height;
	const fit = Math.min(g.width / w, g.height / h),
		cover = Math.max(g.width / w, g.height / h);
	const scale =
		g.framing === 'follow-focus'
			? Math.max(cover, fit * zoom)
			: (g.framing === 'cover' ? cover : fit) * zoom;
	const width = Math.min(g.width, w * scale),
		height = Math.min(g.height, h * scale);
	return {
		slot: { x: (g.width - width) / 2, y: (g.height - height) / 2, width, height },
		w: unit(width / (w * scale)),
		h: unit(height / (h * scale))
	};
}
export function travel(g: Geometry, target: DemoPoint, zoom: number) {
	const { w, h } = dimensions(g, zoom);
	const axis = (v: number, f: number) => (f >= 1 - 1e-9 ? 0.5 : unit((v - f / 2) / (1 - f)));
	return {
		x: axis((target.x - g.crop.x) / g.crop.width, w),
		y: axis((target.y - g.crop.y) / g.crop.height, h)
	};
}
export function viewport(g: Geometry, amount: number, center: DemoPoint) {
	const { slot, w, h } = dimensions(g, amount),
		c = g.crop;
	const window = {
		x: c.x + c.width * (1 - w) * unit(center.x),
		y: c.y + c.height * (1 - h) * unit(center.y),
		width: w * c.width,
		height: h * c.height
	};
	return { window, slot, preAimX: w >= 1 - 1e-9, preAimY: h >= 1 - 1e-9 };
}
export type Viewport = ReturnType<typeof viewport>;
export function toSlot({ window: w, slot: s }: Viewport, p: DemoPoint) {
	return {
		x: s.x + ((p.x - w.x) * s.width) / w.width,
		y: s.y + ((p.y - w.y) * s.height) / w.height
	};
}
export function mapCanvas(
	g: Geometry,
	t: ItemTransform = {},
	cw: number,
	ch: number,
	p: DemoPoint,
	inverse = false
) {
	const ax = t.anchorX ?? g.width / 2,
		ay = t.anchorY ?? g.height / 2;
	const cx = cw / 2 + (t.x ?? 0),
		cy = ch / 2 + (t.y ?? 0);
	const sx = (t.scaleX ?? 1) * (t.flipHorizontal ? -1 : 1),
		sy = (t.scaleY ?? 1) * (t.flipVertical ? -1 : 1);
	const angle = ((t.rotation ?? 0) * Math.PI) / 180,
		c = Math.cos(angle),
		s = Math.sin(angle);
	if (inverse)
		return {
			x: ax + ((p.x - cx) * c + (p.y - cy) * s) / sx,
			y: ay + ((p.y - cy) * c - (p.x - cx) * s) / sy
		};
	const x = (p.x - ax) * sx,
		y = (p.y - ay) * sy;
	return { x: cx + x * c - y * s, y: cy + x * s + y * c };
}
