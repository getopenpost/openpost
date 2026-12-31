/* Commands for any layer: properties, geometry, order, groups. */
import { z } from 'zod';
import { cloneImageEditorLayer } from '../document';
import { rotateImageEditorTransformAroundCenter } from '../crop';
import type { ImageEditorPage, ImageEditorTransform } from '../types';
import { changedEffects, effectArgs, layerMask, lookArgs } from './build';
import { describeLayers } from './compose';
import {
	anchorShares,
	contentArea,
	resolveLength,
	transformBounds,
	unionBox,
	visibleBox
} from './layout';
import {
	changeLayer,
	editableLayers,
	findLayer,
	findPage,
	layersByPage,
	pageSize,
	samePage,
	withSelection
} from './targets';
import {
	ANCHORS,
	imageAction,
	type ImageActionContext,
	ImageActionError,
	invalidAction,
	layerIDArg,
	layerIDsArg,
	lengthArg,
	pageIDsArg
} from './types';

function moveLayer(
	context: ImageActionContext,
	page: ImageEditorPage,
	id: string,
	update: Partial<ImageEditorTransform>
): void {
	withSelection(context, page, [id], () => context.editor.updateTransform(id, update));
}

export const layerActions = [
	imageAction({
		id: 'layer.set',
		description:
			'Rename, show or hide, lock or unlock layers, or set their opacity from 0 to 1. Works on locked layers except for opacity.',
		keywords: [
			'rename layer',
			'hide',
			'show',
			'visibility',
			'lock',
			'unlock',
			'opacity',
			'transparency'
		],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			name: z.string().trim().min(1).max(120).optional(),
			visible: z.boolean().optional(),
			locked: z.boolean().optional(),
			opacity: z.number().min(0).max(1).optional()
		}),
		run(context, { layer_ids, opacity, ...rest }) {
			const changes = Object.fromEntries(
				Object.entries(rest).filter(([, value]) => value !== undefined)
			);
			if (opacity === undefined && !Object.keys(changes).length)
				invalidAction('layer.set needs name, visible, locked or opacity');
			const targets = layer_ids.map((id) => findLayer(context, id));
			// Unlocking first lets one action unlock a layer and fade it.
			for (const target of targets)
				if (Object.keys(changes).length) changeLayer(context, target, changes);
			if (opacity !== undefined)
				for (const target of editableLayers(
					context,
					targets.map(({ layer }) => layer.id)
				))
					changeLayer(context, target, { opacity });
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.transform',
		description:
			'Move, resize, rotate or mirror layers. x and y are the top left corner; move_x and move_y are relative. at places a layer inside the page margins. Giving only width or height to a picture keeps its proportions. A group moves and scales its content.',
		keywords: [
			'make it bigger',
			'make it smaller',
			'scale',
			'resize',
			'move',
			'rotate',
			'flip',
			'mirror',
			'reposition'
		],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			x: lengthArg.optional(),
			y: lengthArg.optional(),
			move_x: z.number().optional(),
			move_y: z.number().optional(),
			width: lengthArg.optional(),
			height: lengthArg.optional(),
			keep_ratio: z.boolean().optional(),
			rotation: z.number().min(-360).max(360).optional(),
			flip_x: z.boolean().optional(),
			flip_y: z.boolean().optional(),
			at: z.enum(ANCHORS).optional(),
			margin: lengthArg.optional()
		}),
		run(context, args) {
			const { layer_ids, at, margin, keep_ratio, move_x, move_y, ...fields } = args;
			if (Object.keys(args).length < 2) invalidAction('layer.transform needs a field to change');
			const targets = editableLayers(context, layer_ids);
			for (const { page, layer } of targets) {
				const size = pageSize(context, page);
				const before = layer.transform;
				const update: Partial<ImageEditorTransform> = {};
				if (fields.width !== undefined) update.width = resolveLength(fields.width, size.width);
				if (fields.height !== undefined) update.height = resolveLength(fields.height, size.height);
				if ((update.width ?? 1) <= 0 || (update.height ?? 1) <= 0)
					invalidAction('width and height must be larger than 0');
				if (keep_ratio ?? (layer.type === 'image' && layer.image?.fit !== 'stretch')) {
					if (update.width !== undefined && update.height === undefined)
						update.height = (before.height * update.width) / before.width;
					else if (update.height !== undefined && update.width === undefined)
						update.width = (before.width * update.height) / before.height;
				}
				if (fields.flip_x !== undefined) update.flip_x = fields.flip_x;
				if (fields.flip_y !== undefined) update.flip_y = fields.flip_y;
				if (fields.rotation !== undefined) {
					const turned = rotateImageEditorTransformAroundCenter(
						{ ...before, ...update },
						fields.rotation
					);
					Object.assign(update, { x: turned.x, y: turned.y, rotation: turned.rotation });
				}
				if (fields.x !== undefined) update.x = resolveLength(fields.x, size.width);
				if (fields.y !== undefined) update.y = resolveLength(fields.y, size.height);
				if (move_x) update.x = (update.x ?? before.x) + move_x;
				if (move_y) update.y = (update.y ?? before.y) + move_y;
				if (at) {
					const next = { ...before, ...update };
					const bounds = transformBounds(next);
					const area = contentArea(size, margin);
					const share = anchorShares(at);
					update.x = next.x + area.x + (area.width - bounds.width) * share.x - bounds.x;
					update.y = next.y + area.y + (area.height - bounds.height) * share.y - bounds.y;
				}
				withSelection(context, page, [layer.id], () =>
					context.editor.updateTransform(layer.id, update)
				);
			}
			const ids = targets.map(({ layer }) => layer.id);
			return { ids, layers: describeLayers(context, ids) };
		}
	}),
	imageAction({
		id: 'layer.duplicate',
		description:
			'Copy layers, slightly offset on the same page, or to the same place on other pages with to_pages. Returns the ids of the copies.',
		keywords: ['copy layer', 'clone'],
		args: z.strictObject({ layer_ids: layerIDsArg, to_pages: pageIDsArg.optional() }),
		run(context, { layer_ids, to_pages }) {
			const targets = layer_ids.map((id) => findLayer(context, id));
			const { editor } = context;
			if (!to_pages) {
				const ids = [...layersByPage(targets)].flatMap(([page, selected]) =>
					withSelection(context, page, selected, () => {
						editor.duplicateSelected();
						return editor.selectedLayerIDs;
					})
				);
				return { ids };
			}
			if (targets.some(({ layer }) => layer.type === 'group'))
				invalidAction('Copy the layers inside a group to other pages, not the group');
			const ids: string[] = [];
			for (const pageID of to_pages) {
				const page = findPage(context, pageID);
				for (const { layer } of targets) {
					const copy = cloneImageEditorLayer(layer, layer.name);
					copy.transform = { ...layer.transform };
					editor.addLayer(copy, page.id);
					ids.push(copy.id);
				}
			}
			return { ids };
		}
	}),
	imageAction({
		id: 'layer.delete',
		description: 'Delete layers. A group goes with everything in it.',
		keywords: ['remove layer', 'erase layer'],
		args: z.strictObject({ layer_ids: layerIDsArg }),
		run(context, { layer_ids }) {
			const targets = editableLayers(context, layer_ids);
			for (const [page, ids] of layersByPage(targets))
				withSelection(context, page, ids, () => context.editor.deleteSelected());
			return { removed: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.group',
		description: 'Group two or more layers of one page. Returns the id of the group.',
		keywords: ['combine layers', 'bundle'],
		args: z.strictObject({
			layer_ids: layerIDsArg.min(2),
			name: z.string().trim().min(1).max(120).optional()
		}),
		run(context, { layer_ids, name }) {
			const targets = editableLayers(context, layer_ids);
			const page = samePage(targets, 'layer.group');
			const [id] = withSelection(
				context,
				page,
				targets.map(({ layer }) => layer.id),
				() => {
					context.editor.groupSelected();
					return context.editor.selectedLayerIDs;
				}
			);
			const group = findLayer(context, id ?? '');
			if (group.layer.type !== 'group')
				invalidAction('These layers cannot be grouped; name layers that are not inside each other');
			if (name) changeLayer(context, group, { name });
			return { id: group.layer.id };
		}
	}),
	imageAction({
		id: 'layer.ungroup',
		description: 'Take groups apart and keep their layers. Returns the ids of the layers.',
		keywords: ['separate layers', 'unbundle'],
		args: z.strictObject({ layer_ids: layerIDsArg }),
		run(context, { layer_ids }) {
			const targets = editableLayers(context, layer_ids);
			const group = targets.find(({ layer }) => layer.type !== 'group');
			if (group) invalidAction(`${group.layer.id} is not a group`);
			const ids = [...layersByPage(targets)].flatMap(([page, selected]) =>
				withSelection(context, page, selected, () => {
					context.editor.ungroupSelected();
					return context.editor.selectedLayerIDs;
				})
			);
			return { ids, removed: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.move_to_group',
		description: 'Move a layer into a group on its page, or out of its group with group_id null.',
		keywords: ['nest layer', 'reparent'],
		args: z.strictObject({ layer_id: layerIDArg, group_id: layerIDArg.nullable() }),
		run(context, { layer_id, group_id }) {
			const [target] = editableLayers(context, [layer_id]);
			const { page, layer } = target!;
			const group = group_id === null ? undefined : findLayer(context, group_id, page).layer.id;
			const moved = withSelection(context, page, [layer.id], () =>
				context.editor.moveLayerToGroup(layer.id, group)
			);
			if (!moved && layer.parent_id !== group)
				invalidAction(`${layer.id} cannot move there; group_id must be an unlocked group`);
			return { ids: [layer.id] };
		}
	}),
	imageAction({
		id: 'layer.order',
		description:
			'Change what is in front. to: front, forward, backward or back, or above or below another layer with target_id.',
		keywords: [
			'bring to front',
			'send to back',
			'z-index',
			'stacking',
			'move behind',
			'move above'
		],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			to: z.enum(['front', 'forward', 'backward', 'back', 'above', 'below']),
			target_id: layerIDArg.optional()
		}),
		run(context, { layer_ids, to, target_id }) {
			const targets = editableLayers(context, layer_ids);
			if (to === 'above' || to === 'below') {
				if (!target_id) return invalidAction(`to "${to}" needs target_id`);
				const page = samePage(targets, 'layer.order');
				const anchor = findLayer(context, target_id, page).layer;
				const ordered = to === 'above' ? targets.toReversed() : targets;
				for (const { layer } of ordered) {
					if (layer.parent_id !== anchor.parent_id)
						invalidAction(`${layer.id} and ${anchor.id} are not in the same group`);
					withSelection(context, page, [layer.id], () =>
						context.editor.moveLayerRelative(layer.id, anchor.id, to)
					);
				}
			} else
				for (const [page, ids] of layersByPage(targets))
					withSelection(context, page, ids, () => context.editor.reorderSelected(to));
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.align',
		description:
			'Line up layers of one page: left, center_x, right, top, center_y or bottom. One layer aligns to the page; several align to each other unless to is "page" or "margins". by "letters" lines up the words themselves instead of their wider text box.',
		keywords: ['center', 'centre', 'line up', 'snap', 'left', 'right', 'top', 'bottom'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			alignment: z.enum(['left', 'center_x', 'right', 'top', 'center_y', 'bottom']),
			to: z.enum(['selection', 'page', 'margins']).optional(),
			by: z.enum(['box', 'letters']).optional(),
			margin: lengthArg.optional()
		}),
		run(context, { layer_ids, alignment, to, by, margin }) {
			const targets = editableLayers(context, layer_ids);
			const page = samePage(targets, 'layer.align');
			const ids = targets.map(({ layer }) => layer.id);
			const boxes = targets.map(({ layer }) =>
				by === 'letters' ? visibleBox(layer, context.measure) : transformBounds(layer.transform)
			);
			const area =
				(to ?? (targets.length > 1 ? 'selection' : 'page')) === 'selection'
					? unionBox(boxes)
					: contentArea(pageSize(context, page), to === 'margins' ? margin : 0);
			const share = { left: 0, top: 0, center_x: 0.5, center_y: 0.5, right: 1, bottom: 1 }[
				alignment
			];
			const across = alignment === 'left' || alignment === 'center_x' || alignment === 'right';
			for (const [index, { layer }] of targets.entries()) {
				const box = boxes[index]!;
				const { x, y } = layer.transform;
				moveLayer(
					context,
					page,
					layer.id,
					across
						? { x: x + area.x - box.x + (area.width - box.width) * share }
						: { y: y + area.y - box.y + (area.height - box.height) * share }
				);
			}
			return { ids, layers: describeLayers(context, ids) };
		}
	}),
	imageAction({
		id: 'layer.distribute',
		description:
			'Space three or more layers of one page evenly between the first and the last, or put an exact gap in pixels between two or more, counted from the letters of a text.',
		keywords: ['space evenly', 'even spacing', 'tidy up'],
		args: z.strictObject({
			layer_ids: layerIDsArg.min(2),
			axis: z.enum(['horizontal', 'vertical']),
			gap: lengthArg.optional()
		}),
		run(context, { layer_ids, axis, gap }) {
			const targets = editableLayers(context, layer_ids);
			const page = samePage(targets, 'layer.distribute');
			const ids = targets.map(({ layer }) => layer.id);
			if (gap === undefined && ids.length < 3)
				invalidAction('Two layers need a gap; without one, name three or more');
			if (gap === undefined) {
				withSelection(context, page, ids, () => context.editor.distributeSelected(axis));
				return { ids, layers: describeLayers(context, ids) };
			}
			const [start, length] =
				axis === 'horizontal' ? (['x', 'width'] as const) : (['y', 'height'] as const);
			const space = resolveLength(gap, pageSize(context, page)[length]);
			const placed = targets
				.map(({ layer }) => ({ layer, box: visibleBox(layer, context.measure) }))
				.toSorted((left, right) => left.box[start] - right.box[start]);
			let next = placed[0]!.box[start];
			for (const { layer, box } of placed) {
				moveLayer(context, page, layer.id, {
					[start]: layer.transform[start] + next - box[start]
				});
				next += box[length] + space;
			}
			return { ids, layers: describeLayers(context, ids) };
		}
	}),
	imageAction({
		id: 'layer.effects',
		description:
			'Blend mode, shadows and border of layers. preset applies a saved effect by name or id first. null removes one effect, reset removes all.',
		keywords: ['drop shadow', 'shadow', 'border', 'stroke', 'outline', 'blend mode', 'glow'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			preset: z.string().min(1).optional(),
			reset: z.boolean().optional(),
			blend_mode: lookArgs.blend_mode,
			...effectArgs
		}),
		run(context, { layer_ids, preset, reset, ...change }) {
			const targets = editableLayers(context, layer_ids);
			const presets = context.editor.brandKit?.effect_presets ?? [];
			const saved = presets.find((entry) => entry.id === preset || entry.name === preset);
			if (preset && !saved)
				throw new ImageActionError(
					'missing_target',
					`Effect "${preset}" does not exist; saved effects: ${presets.map((entry) => entry.name).join(', ') || 'none'}`
				);
			for (const target of targets)
				changeLayer(context, target, {
					effects: changedEffects(
						context,
						target.layer.type,
						saved ? structuredClone(saved.effects) : reset ? undefined : target.layer.effects,
						change
					)
				});
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	}),
	imageAction({
		id: 'layer.mask',
		description:
			'Cut layers to a shape, round their corners, or remove the mask with shape null. inset shrinks the shape, in pixels.',
		keywords: ['clip', 'crop to circle', 'rounded corners', 'cut out', 'shape mask', 'frame'],
		args: z.strictObject({
			layer_ids: layerIDsArg,
			shape: z.enum(['rectangle', 'rounded_rectangle', 'circle', 'ellipse', 'diamond']).nullable(),
			radius: z.number().min(0).max(2000).optional(),
			inset: z.number().min(0).max(2000).optional()
		}),
		run(context, { layer_ids, shape, radius, inset }) {
			const targets = editableLayers(context, layer_ids);
			for (const target of targets) {
				if (target.layer.type === 'group') invalidAction('A group cannot have a mask');
				const mask =
					shape === null ? undefined : layerMask(target.layer, { shape, rounded: radius });
				changeLayer(context, target, { mask: mask && { ...mask, inset: inset ?? 0 } });
			}
			return { ids: targets.map(({ layer }) => layer.id) };
		}
	})
];
