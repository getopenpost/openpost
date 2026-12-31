/* Commands for pages: order, size, background, guides. */
import { z } from 'zod';
import { blankImageEditorPage, cloneImageEditorPage } from '../document';
import { resizeImageEditorPage } from '../resize';
import { IMAGE_EDITOR_LIMITS, type ImageEditorPage } from '../types';
import { backgroundArg, buildGradientValue, readableInk, resolveMedia } from './build';
import {
	applyBackground,
	composeLayers,
	newLayerSchema,
	pageLayoutArgs,
	resolveSize
} from './compose';
import { resolveLength } from './layout';
import { findPage, findPages, openDocument, pageSize, withSelection } from './targets';
import {
	formatArg,
	imageAction,
	invalidAction,
	lengthArg,
	pageIDArg,
	pageIDsArg,
	type ImageActionContext
} from './types';

export function requirePageRoom(context: ImageActionContext, added: number): void {
	const count = openDocument(context).pages.length;
	if (count + added > IMAGE_EDITOR_LIMITS.maxPages)
		invalidAction(
			`A design holds ${IMAGE_EDITOR_LIMITS.maxPages} pages; it has ${count} and this adds ${added}`
		);
}

interface CopiedPage {
	id: string;
	/** The id of each layer by its name. */
	layers: Record<string, string>;
}

export function copiedPageSummary(page: ImageEditorPage): CopiedPage {
	const counts = new Map<string, number>();
	const layers: Record<string, string> = {};
	for (const layer of page.layers) {
		const seen = (counts.get(layer.name) ?? 0) + 1;
		counts.set(layer.name, seen);
		layers[seen === 1 ? layer.name : `${layer.name} #${seen}`] = layer.id;
	}
	return { id: page.id, layers };
}

export const resizeModeArg = z
	.enum(['smart', 'fit', 'fill', 'stretch'])
	.describe(
		'smart (default) keeps text and logos in proportion and refills backgrounds; fit shows everything; fill covers and may cut the sides; stretch distorts.'
	);

export const pageActions = [
	imageAction({
		id: 'page.add',
		description:
			'Add a page, blank or finished: background, and layers as in design.compose. It takes the size of the page on screen unless format or width and height are given.',
		keywords: ['new page', 'new slide', 'add slide', 'insert page', 'carousel slide'],
		args: z.strictObject({
			name: z.string().trim().min(1).max(120).optional(),
			index: z.number().int().min(0).max(34).optional().describe('Position from 0; default last.'),
			format: formatArg.optional(),
			width: z.number().int().min(64).max(4096).optional(),
			height: z.number().int().min(64).max(4096).optional(),
			...pageLayoutArgs,
			layers: z.array(newLayerSchema).max(60).default([])
		}),
		run(context, args) {
			requirePageRoom(context, 1);
			const document = openDocument(context);
			const size = resolveSize(context, args) ?? pageSize(context, findPage(context));
			const page = blankImageEditorPage(args.name ?? `Page ${document.pages.length + 1}`);
			page.width_px = size.width;
			page.height_px = size.height;
			const ink = args.background
				? applyBackground(context, { page, size }, args.background)
				: readableInk(context, '#ffffff');
			const layers = composeLayers(context, { page, size, ink }, args.layers, {
				margin: args.margin,
				stack: args.stack ?? 'middle',
				align: args.align ?? 'left',
				gap: args.gap
			});
			context.editor.mutate('Add page', (draft) => {
				draft.pages.splice(args.index ?? draft.pages.length, 0, page);
			});
			context.show(page.id);
			return { id: page.id, layers };
		}
	}),
	imageAction({
		id: 'page.duplicate',
		description:
			'Copy pages. Each copy follows its page. Returns each copy id and its layer name -> id map.',
		keywords: ['copy page', 'clone slide', 'duplicate slide'],
		args: z.strictObject({ page_ids: pageIDsArg }),
		run(context, { page_ids }) {
			requirePageRoom(context, page_ids.length);
			const copies = page_ids.map((id) => {
				const page = findPage(context, id);
				const size = pageSize(context, page);
				const copy: ImageEditorPage = {
					...cloneImageEditorPage(page, page.name),
					width_px: size.width,
					height_px: size.height
				};
				context.editor.mutate('Duplicate page', (draft) => {
					draft.pages.splice(draft.pages.findIndex((entry) => entry.id === page.id) + 1, 0, copy);
				});
				return copy;
			});
			context.show(copies[0]!.id);
			return {
				ids: copies.map((page) => page.id),
				pages: copies.map(copiedPageSummary)
			};
		}
	}),
	imageAction({
		id: 'page.delete',
		description: 'Delete pages. A design keeps at least one page.',
		keywords: ['remove page', 'delete slide'],
		args: z.strictObject({ page_ids: pageIDsArg }),
		run(context, { page_ids }) {
			const ids = new Set(findPages(context, page_ids).map((page) => page.id));
			if (openDocument(context).pages.length <= ids.size)
				invalidAction('Cannot delete the last page');
			context.editor.mutate('Delete page', (draft) => {
				draft.pages = draft.pages.filter((page) => !ids.has(page.id));
			});
			return { removed: [...ids] };
		}
	}),
	imageAction({
		id: 'page.order',
		description:
			'Move one page to a position counted from 0, or give the full order with page_ids.',
		keywords: ['reorder pages', 'move slide', 'rearrange slides'],
		args: z.strictObject({
			page_id: pageIDArg.optional(),
			index: z.number().int().min(0).max(34).optional(),
			page_ids: pageIDsArg.optional()
		}),
		run(context, { page_id, index, page_ids }) {
			const { pages } = openDocument(context);
			if (page_ids) {
				const ids = findPages(context, page_ids).map((page) => page.id);
				if (new Set(ids).size !== pages.length || ids.length !== pages.length)
					invalidAction(`page_ids must name all ${pages.length} pages once`);
				ids.forEach((id, position) => context.editor.reorderPage(id, position));
				return { ids };
			}
			if (page_id === undefined || index === undefined || index >= pages.length)
				return invalidAction('page.order needs page_id and an existing index, or page_ids');
			const page = findPage(context, page_id);
			context.editor.reorderPage(page.id, index);
			return { ids: [page.id] };
		}
	}),
	imageAction({
		id: 'page.set',
		description: 'Rename a page.',
		keywords: ['rename page', 'rename slide'],
		args: z.strictObject({ page_id: pageIDArg, name: z.string().trim().min(1).max(120) }),
		run(context, { page_id, name }) {
			const page = findPage(context, page_id);
			context.editor.mutate('Rename page', (draft) => {
				draft.pages.find((entry) => entry.id === page.id)!.name = name;
			});
			return { id: page.id };
		}
	}),
	imageAction({
		id: 'page.style',
		description:
			'Make pages look like one page: its background, fonts, text sizes, text colours and shape colours. Words, pictures and positions stay. Largest text takes the look of the largest text, and so on down.',
		keywords: ['same style', 'match style', 'consistent carousel', 'copy style', 'restyle slides'],
		args: z.strictObject({
			from_page_id: pageIDArg,
			page_ids: pageIDsArg.optional().describe('Default: every other page.')
		}),
		run(context, { from_page_id, page_ids }) {
			const from = findPage(context, from_page_id);
			const ids = findPages(context, page_ids)
				.map((page) => page.id)
				.filter((id) => id !== from.id);
			if (ids.length === 0) invalidAction('page.style needs another page to change');
			context.editor.stylePagesLike(from.id, ids);
			return { ids };
		}
	}),
	imageAction({
		id: 'page.resize',
		description:
			'Change the size of pages and lay their content out again. canvas_only changes the page and leaves every layer where it is. To keep the original and add other sizes use design.copies.',
		keywords: [
			'canvas size',
			'aspect ratio',
			'dimensions',
			'make it bigger',
			'crop canvas',
			'instagram',
			'story'
		],
		args: z.strictObject({
			page_ids: pageIDsArg.optional().describe('Default: every page.'),
			format: formatArg.optional(),
			width: z.number().int().min(64).max(4096).optional(),
			height: z.number().int().min(64).max(4096).optional(),
			mode: resizeModeArg.default('smart'),
			canvas_only: z.boolean().optional()
		}),
		run(context, { page_ids, mode, canvas_only, ...wanted }) {
			const size = resolveSize(context, wanted);
			if (!size) return invalidAction('page.resize needs format, or width and height');
			const pages = findPages(context, page_ids);
			const whole = pages.length === openDocument(context).pages.length;
			let resized = openDocument(context);
			if (!canvas_only)
				for (const page of pages)
					resized = resizeImageEditorPage(resized, page.id, {
						width: size.width,
						height: size.height,
						mode
					});
			context.editor.mutate('Resize page', (draft) => {
				for (const { id } of pages) {
					const index = draft.pages.findIndex((page) => page.id === id);
					draft.pages[index] = {
						...(canvas_only ? draft.pages[index]! : structuredClone(resized.pages[index]!)),
						width_px: size.width,
						height_px: size.height
					};
				}
				// New pages and the library card follow the document size.
				if (whole) {
					draft.width_px = size.width;
					draft.height_px = size.height;
					draft.preset_key = size.key;
				}
			});
			return { ids: pages.map((page) => page.id), width_px: size.width, height_px: size.height };
		}
	}),
	imageAction({
		id: 'page.background',
		description:
			'Set the background of pages: a colour, a gradient, a picture or "transparent". A picture given here belongs to the page and covers it; use image.add with fill_page to crop or tint it.',
		keywords: [
			'backdrop',
			'canvas color',
			'fill background',
			'transparent background',
			'gradient background'
		],
		args: z.strictObject({
			page_ids: pageIDsArg.optional().describe('Default: the page on screen.'),
			background: backgroundArg,
			opacity: z.number().min(0).max(1).default(1)
		}),
		run(context, { page_ids, background, opacity }) {
			const pages = page_ids ? findPages(context, page_ids) : [findPage(context)];
			for (const page of pages) {
				const { editor } = context;
				if (background instanceof Object && 'image' in background) {
					const media = resolveMedia(context, background.image);
					withSelection(context, page, [], () =>
						editor.setPageBackground({
							type: 'image',
							opacity,
							image: { media_id: media.id, fit: 'cover' }
						})
					);
					continue;
				}
				if (background instanceof Object && 'gradient' in background) {
					const gradient = buildGradientValue(
						context,
						pageSize(context, page),
						background.gradient
					);
					withSelection(context, page, [], () =>
						editor.setPageBackground({ type: 'gradient', opacity, gradient })
					);
					continue;
				}
				const draft = structuredClone({ ...page, layers: [] });
				applyBackground(context, { page: draft, size: pageSize(context, page) }, background);
				const color = draft.background_color;
				withSelection(context, page, [], () =>
					editor.setPageBackground(
						color.endsWith('00') && color.length === 9
							? { type: 'transparent', opacity: 1 }
							: { type: 'solid', color, opacity }
					)
				);
			}
			return { ids: pages.map((page) => page.id) };
		}
	}),
	imageAction({
		id: 'page.guides',
		description:
			'Set the guide lines of a page, in pixels or percent, or clear them with empty lists. Guides help people line things up and are never exported.',
		keywords: ['ruler', 'grid lines', 'alignment guides', 'margins'],
		args: z.strictObject({
			page_id: pageIDArg.optional(),
			horizontal: z.array(lengthArg).max(100).optional(),
			vertical: z.array(lengthArg).max(100).optional()
		}),
		run(context, { page_id, horizontal, vertical }) {
			const page = findPage(context, page_id);
			const size = pageSize(context, page);
			const lines = (values: (number | string)[], whole: number) =>
				values.map((value) => Math.min(whole, Math.max(0, resolveLength(value, whole))));
			context.editor.mutate('Set guides', (draft) => {
				const target = draft.pages.find((entry) => entry.id === page.id)!;
				target.guides = {
					horizontal: horizontal
						? lines(horizontal, size.height)
						: (page.guides?.horizontal.slice() ?? []),
					vertical: vertical ? lines(vertical, size.width) : (page.guides?.vertical.slice() ?? [])
				};
			});
			return { id: page.id };
		}
	})
];
