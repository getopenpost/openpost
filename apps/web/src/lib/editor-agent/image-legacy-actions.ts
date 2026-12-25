/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- Reshapes untrusted JSON; the command schemas validate the outcome. */
/*
 * The first image_edit actions were {kind, target_id, value}. Agents and saved
 * prompts still send them, so they are rewritten as the commands that replaced them.
 */
import type { RequestedAction } from '#lib/image-editor/actions/run.ts';

interface OldAction {
	kind: string;
	target?: unknown;
	value: Record<string, unknown>;
}

type Rewrite = (action: OldAction) => { kind: string; args: Record<string, unknown> };

function onLayer(kind: string, args: (value: OldAction['value']) => object): Rewrite {
	return ({ target, value }) => ({ kind, args: { layer_ids: [target], ...args(value) } });
}

const REWRITES = {
	'image.add': ({ value: { media_id, ...rest } }) => ({
		kind: 'image.add',
		args: { media: media_id, ...rest }
	}),
	'text.add': ({ value }) => ({ kind: 'text.add', args: value }),
	'shape.add': ({ value }) => ({ kind: 'shape.add', args: value }),
	'text.set': ({ target, value: { text } }) => ({
		kind: 'text.set',
		args: { layer_id: target, text }
	}),
	'text.style': onLayer(
		'text.style',
		({ font_family, font_asset_id, font_size, color, align }) => ({
			font: font_asset_id ?? font_family,
			size: font_size,
			color,
			align
		})
	),
	'layer.rename': onLayer('layer.set', ({ name }) => ({ name })),
	'layer.visible': onLayer('layer.set', ({ visible }) => ({ visible })),
	'layer.opacity': onLayer('layer.set', ({ opacity }) => ({ opacity })),
	'layer.duplicate': onLayer('layer.duplicate', () => ({})),
	'layer.delete': onLayer('layer.delete', () => ({})),
	'layer.ungroup': onLayer('layer.ungroup', () => ({})),
	'layer.group': ({ value: { layer_ids } }) => ({ kind: 'layer.group', args: { layer_ids } }),
	'layer.align': ({ value: { layer_ids, alignment } }) => ({
		kind: 'layer.align',
		args: { layer_ids, alignment }
	}),
	'layer.transform': onLayer('layer.transform', ({ x, y, width, height, rotation }) => ({
		x,
		y,
		width,
		height,
		rotation,
		keep_ratio: false
	})),
	'layer.reorder': onLayer('layer.order', ({ direction }) => ({ to: direction })),
	'image.crop': ({ target, value: { x, y, width, height } }) => ({
		kind: 'image.crop',
		args: { layer_id: target, x, y, width, height }
	}),
	'image.crop_reset': ({ target }) => ({
		kind: 'image.crop',
		args: { layer_id: target, reset: true }
	}),
	'grade.set': ({ target, value: { scope, field, amount } }) => ({
		kind: 'grade.set',
		args: {
			...(scope === 'page' ? { page_id: target } : { layer_ids: [target] }),
			[String(field)]: amount
		}
	}),
	'page.resize': ({ target, value: { width_px, height_px } }) => ({
		kind: 'page.resize',
		args: { page_ids: [target], width: width_px, height: height_px, canvas_only: true }
	}),
	'page.background': ({ target, value: { color } }) => ({
		kind: 'page.background',
		args: { page_ids: [target], background: color }
	}),
	'page.add': () => ({ kind: 'page.add', args: {} }),
	'page.duplicate': ({ target }) => ({ kind: 'page.duplicate', args: { page_ids: [target] } }),
	'page.delete': ({ target }) => ({ kind: 'page.delete', args: { page_ids: [target] } }),
	'page.reorder': ({ target, value: { index } }) => ({
		kind: 'page.order',
		args: { page_id: target, index }
	}),
	'shape.style': ({ target, value: { fill, stroke, stroke_width } }) => ({
		kind: 'shape.style',
		args: {
			layer_ids: [target],
			fill,
			...((stroke !== undefined || stroke_width !== undefined) && {
				outline: { color: stroke, width: stroke_width }
			})
		}
	})
} satisfies Record<string, Rewrite>;
const rewrites = new Map<string, Rewrite>(Object.entries(REWRITES));

function given(args: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
}

/** Reads one entry of image_edit in either shape. Null when it is no action at all. */
export function readImageAction(entry: unknown): RequestedAction | null {
	if (!entry || typeof entry !== 'object' || !('kind' in entry) || typeof entry.kind !== 'string')
		return null;
	// SAFETY: a non-null object with string keys; every field is checked where it is used.
	const { kind, args, ref, target_id, value } = entry as Record<string, unknown> & {
		kind: string;
	};
	const named = typeof ref === 'string' && ref ? { ref } : {};
	const rewrite = rewrites.get(kind);
	if (args !== undefined || !rewrite || (value === undefined && target_id === undefined))
		return { kind, args: args ?? {}, ...named };
	const isRecord = value && typeof value === 'object' && !Array.isArray(value);
	// SAFETY: a non-array object is a record of unchecked values.
	const old = isRecord ? (value as Record<string, unknown>) : {};
	const next = rewrite({ kind, target: target_id, value: old });
	return { kind: next.kind, args: given(next.args), ...named };
}
