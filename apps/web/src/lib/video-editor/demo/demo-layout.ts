import type { TimelineItem, DemoCamera, ItemTransform } from '../project/types.ts';
export const demoLayouts = [
	'clean-screen',
	'padded-screen',
	'screen-camera',
	'round-camera',
	'portrait-split',
	'portrait-focus'
] as const;
export type DemoLayout = (typeof demoLayouts)[number];
export function roles(items: TimelineItem[], kind: (item: TimelineItem) => string | undefined) {
	const videos = items.filter((i) => i.type === 'video');
	const screen =
		videos.find((i) => kind(i) === 'screen') ??
		videos.find((i) => i.demo?.role === 'screen') ??
		videos.find((i) => kind(i) !== 'camera' && i.demo?.role !== 'camera');
	if (!screen) return {};
	const candidates = videos.filter(
		(i) =>
			i !== screen &&
			i.from < screen.from + screen.durationInFrames &&
			screen.from < i.from + i.durationInFrames &&
			(kind(i) === 'camera' ||
				i.demo?.role === 'camera' ||
				(screen.linkedGroupId && i.linkedGroupId === screen.linkedGroupId && kind(i) !== 'screen'))
	);
	const camera =
		candidates.find((i) => i.linkedGroupId && i.linkedGroupId === screen.linkedGroupId) ??
		candidates[0];
	return { screen, camera };
}
export function cameraTransform(
	t: ItemTransform,
	camera: DemoCamera,
	activity: number
): ItemTransform {
	const s = 1 + activity * (camera.scaleDuringZoom - 1);
	const w = t.width ?? 0,
		h = t.height ?? 0;
	const dx =
		(w * camera.pivot.x - (t.anchorX ?? w / 2)) *
		(1 - s) *
		(t.scaleX ?? 1) *
		(t.flipHorizontal ? -1 : 1);
	const dy =
		(h * camera.pivot.y - (t.anchorY ?? h / 2)) *
		(1 - s) *
		(t.scaleY ?? 1) *
		(t.flipVertical ? -1 : 1);
	const a = ((t.rotation ?? 0) * Math.PI) / 180;
	return {
		...t,
		x: (t.x ?? 0) + dx * Math.cos(a) - dy * Math.sin(a),
		y: (t.y ?? 0) + dy * Math.cos(a) + dx * Math.sin(a),
		scaleX: (t.scaleX ?? 1) * s,
		scaleY: (t.scaleY ?? 1) * s
	};
}
export function demoLayout(
	preset: DemoLayout,
	width: number,
	height: number,
	screen: TimelineItem,
	camera?: TimelineItem,
	shrink = true
) {
	const side = Math.min(width, height),
		split = preset === 'portrait-split',
		round = preset === 'round-camera';
	const padded = preset !== 'clean-screen' && preset !== 'portrait-focus',
		pad = padded ? side * 0.045 : 0;
	const shadow = { color: '#00000047', blur: side * 0.025, offsetX: 0, offsetY: side * 0.012 };
	const lower = split ? height * 0.32 : 0;
	const updates: { id: string; patch: Partial<TimelineItem> }[] = [
		{
			id: screen.id,
			patch: {
				demo: {
					...(screen.demo?.role === 'screen' ? screen.demo : undefined),
					role: 'screen',
					framing: preset === 'portrait-focus' ? 'follow-focus' : 'fit'
				},
				transform: {
					x: 0,
					y: -lower / 2,
					width: width - 2 * pad,
					height: height - lower - 2 * pad,
					cornerRadius: pad * 0.42,
					aspectRatioLocked: false
				},
				clipShadow: padded ? shadow : undefined
			}
		}
	];
	if (camera && (round || split || preset === 'screen-camera')) {
		const w = split ? width - 2 * pad : side * (round ? 0.26 : 0.36),
			h = split ? lower - pad : round ? w : w * 0.625;
		updates.push({
			id: camera.id,
			patch: {
				demo: {
					role: 'camera',
					screenItemId: screen.id,
					scaleDuringZoom: shrink && !split ? 0.75 : 1,
					pivot: { x: 1, y: 1 }
				},
				transform: {
					width: w,
					height: h,
					x: (width - w) / 2 - pad,
					y: (height - h) / 2 - pad,
					cornerRadius: round ? w / 2 : pad * 0.42,
					aspectRatioLocked: false
				},
				clipShadow: shadow
			}
		});
	}
	return updates;
}
export function remapScreen(
	item: TimelineItem,
	ids: ReadonlyMap<string, string>
): Partial<TimelineItem> {
	const map = (id: string) => ids.get(id) ?? id;
	return {
		...(item.demo?.role === 'camera' && {
			demo: { ...item.demo, screenItemId: map(item.demo.screenItemId) }
		}),
		...(item.callout && {
			callout: { ...item.callout, screenItemId: map(item.callout.screenItemId) }
		})
	};
}
