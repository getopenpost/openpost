import type { TimelineItem, PointerTrack, DemoRegion } from '../project/types.ts';
import { frameToSourceSeconds } from '../media/render-plan.ts';
import { geometry, viewport, toSlot, mapCanvas, type Viewport } from './focus-geometry.ts';
import { cursorAt, type CursorPose } from './cursor-timeline.ts';
import { focusAt } from './focus-timeline.ts';
import { cameraTransform } from './demo-layout.ts';

export interface DemoFrame {
	view: Viewport;
	pointer?: CursorPose;
	activity: number;
}
const evaluated = Symbol('demoFrame');
export type VisualItem = TimelineItem & { [evaluated]?: DemoFrame };
export function frameOf(item: VisualItem) {
	return item[evaluated];
}
export interface FrameContext {
	width: number;
	height: number;
	fps: number;
	frame: number;
	tracks?: PointerTrack[];
	items: readonly TimelineItem[];
	resolve?: (item: TimelineItem) => TimelineItem;
}
export function screenFrame(item: TimelineItem, c: FrameContext): DemoFrame {
	const g = geometry(item, c.width, c.height);
	if (item.demo?.role === 'camera') g.framing = 'cover';
	const cursor = item.demo?.role === 'screen' ? item.demo.cursor : undefined;
	const track = cursor?.trackId ? c.tracks?.find((t) => t.id === cursor.trackId) : undefined;
	const pose = focusAt(item, c.fps, (c.frame - item.from) / c.fps, g, track);
	const view = viewport(g, pose.amount, pose.center);
	const pointer = cursor
		? cursorAt(
				cursor,
				track,
				frameToSourceSeconds(item, c.frame, c.fps),
				view,
				Math.min(g.width, g.height)
			)
		: undefined;
	return { view, pointer, activity: pose.activity };
}
function projectRegion(screen: TimelineItem, c: FrameContext, region: DemoRegion, view: Viewport) {
	const g = geometry(screen, c.width, c.height);
	const map = (x: number, y: number) =>
		mapCanvas(g, screen.transform, c.width, c.height, toSlot(view, { x, y }));
	const corners = [
		map(region.x, region.y),
		map(region.x + region.width, region.y),
		map(region.x, region.y + region.height),
		map(region.x + region.width, region.y + region.height)
	];
	const xs = corners.map((p) => p.x),
		ys = corners.map((p) => p.y);
	const x = Math.min(...xs),
		y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
export function demoFrame(item: TimelineItem, c: FrameContext): VisualItem {
	if (!item.demo && !item.callout) return item;
	if (item.demo?.role === 'screen') return { ...item, [evaluated]: screenFrame(item, c) };
	const id = item.callout?.screenItemId ?? item.demo?.screenItemId;
	const active = (i: TimelineItem) => i.from <= c.frame && c.frame < i.from + i.durationInFrames;
	const original = c.items.find((i) => i.id === id);
	const source =
		original && !active(original)
			? c.items.find(
					(i) =>
						i.originId === (original.originId ?? id) && i.mediaId === original.mediaId && active(i)
				)
			: original;
	const screen = source && (c.resolve?.(source) ?? source);
	const frame = screen && screenFrame(screen, c);
	if (item.demo?.role === 'camera') {
		const transform = cameraTransform(item.transform ?? {}, item.demo, frame?.activity ?? 0);
		return { ...item, transform, [evaluated]: screenFrame(item, c) };
	}
	if (!item.callout) return item;
	if (!frame || !screen || screen.disabled)
		return { ...item, transform: { ...item.transform, opacity: 0 } };
	const region = item.callout.region,
		w = frame.view.window;
	if (
		region.x >= w.x + w.width ||
		region.x + region.width <= w.x ||
		region.y >= w.y + w.height ||
		region.y + region.height <= w.y
	)
		return { ...item, transform: { ...item.transform, opacity: 0 } };
	const r = projectRegion(screen, c, region, frame.view);
	if (item.shapeType === 'spotlight')
		return {
			...item,
			transform: { ...item.transform, x: 0, y: 0, width: c.width, height: c.height },
			callout: {
				...item.callout,
				region: {
					x: r.x / c.width,
					y: r.y / c.height,
					width: r.width / c.width,
					height: r.height / c.height
				}
			}
		};
	return {
		...item,
		transform: {
			...item.transform,
			x: r.x + (r.width - c.width) / 2,
			y: r.y + (r.height - c.height) / 2,
			width: r.width,
			height: r.height
		}
	};
}
