/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Action results are open JSON records for the MCP reply; arguments are parsed by each action's schema. */
/* Commands for the whole design: filling, sizes, brand, templates, versions and the check. */
import { z } from 'zod';
import { imageEditorBrandPaletteVariations } from '../brand-apply';
import {
	createImageEditorCheckpoint,
	createImageEditorDesign,
	createImageEditorTemplate,
	deleteImageEditorEffectPreset,
	restoreImageEditorRevision,
	saveImageEditorBrandKit,
	saveImageEditorDesign,
	saveImageEditorEffectPreset
} from '../api';
import { cloneImageEditorDocument, cloneImageEditorPage } from '../document';
import { defaultLayerEffects } from '../effects';
import { imageEditorPageDimensions } from '../page-dimensions';
import { resizeImageEditorDocument, resizeImageEditorPagesAsCopies } from '../resize';
import type { ImageEditorDocument, ImageEditorPage, ImageEditorTemplate } from '../types';
import { queryImageEditorRevisions } from '#lib/query/image-editor.ts';
import { checkOpenImageDesign } from './browser';
import { resolveColor, resolveFont, resolveMedia } from './build';
import { isBlankDesign, resolveSize } from './compose';
import { replacePicture } from './content-actions';
import { contentArea, fitTextToBox, readableFontSize, transformBounds, type Box } from './layout';
import { copiedPageSummary, requirePageRoom, resizeModeArg } from './page-actions';
import { findLayer, findPages, openDocument, pageSize, withSelection } from './targets';
import {
	colorArg,
	focusArg,
	formatArg,
	imageAction,
	ImageActionError,
	invalidAction,
	layerIDArg,
	mediaArg,
	pageIDsArg,
	type ImageActionContext,
	type ImageActionServices
} from './types';

const MAX_DESIGN_ROWS = 50;

const fillValue = z.union([
	z.string().max(5000),
	z.strictObject({ text: z.string().max(5000), color: colorArg.optional() }),
	z.strictObject({ media: mediaArg, focus: focusArg.optional() })
]);
const fillValues = z
	.record(z.string(), fillValue)
	.describe(
		'Layer name (or template slot) to its new content: words for a text layer, a media id or file name for a picture. An empty string hides the layer.'
	);
type FillValues = z.output<typeof fillValues>;

function matches(name: string, wanted: string): boolean {
	return name.trim().toLocaleLowerCase() === wanted.trim().toLocaleLowerCase();
}

/** The lowest point text may reach before it runs into something below it. */
function roomBelow(
	page: ImageEditorPage,
	layerID: string,
	size: { width: number; height: number }
) {
	const layer = page.layers.find((entry) => entry.id === layerID)!;
	const box = transformBounds(layer.transform);
	const gap = Math.min(size.width, size.height) * 0.015;
	let bottom = size.height - contentArea(size, '4%').y;
	for (const other of page.layers) {
		if (other.id === layer.id || other.type === 'group' || !other.visible) continue;
		const around = transformBounds(other.transform);
		const across = around.x < box.x + box.width && around.x + around.width > box.x;
		if (!across) continue;
		if (around.y >= box.y + box.height - gap) bottom = Math.min(bottom, around.y - gap);
		else if (contains(around, box) && other.type === 'shape')
			bottom = Math.min(bottom, around.y + around.height - gap * 2);
	}
	return Math.max(box.height, bottom - box.y);
}

function contains(outer: Box, inner: Box): boolean {
	return (
		outer.x <= inner.x + 1 &&
		outer.y <= inner.y + 1 &&
		outer.x + outer.width >= inner.x + inner.width - 1 &&
		outer.y + outer.height >= inner.y + inner.height - 1
	);
}

/** Puts values into the pages that are in the document. Returns the texts that do not fit. */
function fillPages(
	context: ImageActionContext,
	pageIDs: string[],
	values: FillValues,
	label: string,
	slots: ReadonlyMap<string, string[]> = new Map()
): string[] {
	const crowded: string[] = [];
	for (const [name, value] of Object.entries(values)) {
		const pages = pageIDs.map((id) => openDocument(context).pages.find((page) => page.id === id)!);
		const slotLayers = slots.get(name);
		const targets = pages.flatMap((page) =>
			page.layers.flatMap((layer) =>
				layer.id === name || slotLayers?.includes(layer.id) || matches(layer.name, name)
					? [{ page, layer }]
					: []
			)
		);
		if (!targets.length)
			invalidAction(
				`${label}: no layer is called "${name}"; layers: ${[
					...new Set([
						...slots.keys(),
						...pages.flatMap((page) =>
							page.layers.filter((layer) => layer.text || layer.image).map((layer) => layer.name)
						)
					])
				]
					.slice(0, 40)
					.join(', ')}`
			);
		for (const target of targets) {
			const { page, layer } = target;
			const words = value instanceof Object ? ('text' in value ? value.text : null) : value;
			if (words === '') {
				withSelection(context, page, [layer.id], () =>
					context.editor.updateLayer(layer.id, { visible: false })
				);
				continue;
			}
			if (layer.image) {
				const media = value instanceof Object && 'media' in value ? value : { media: words ?? '' };
				replacePicture(context, target, media.media, media.focus);
				continue;
			}
			if (!layer.text || words === null)
				invalidAction(
					`${label}: "${name}" is ${layer.text ? 'text' : `a ${layer.type}`}, not a picture`
				);
			const size = pageSize(context, page);
			const color = value instanceof Object && 'text' in value ? value.color : undefined;
			const text = {
				...layer.text!,
				text: words!,
				runs: undefined,
				...(color !== undefined && { color: resolveColor(context, color) })
			};
			const curved = text.curve && text.curve.type !== 'none';
			const { width } = layer.transform;
			const fitted = curved
				? { fontSize: text.font_size, width, height: layer.transform.height, fits: true }
				: fitTextToBox(
						text,
						{ width, height: roomBelow(page, layer.id, size) },
						Math.min(readableFontSize(size), text.font_size),
						context.measure
					);
			if (!fitted.fits) crowded.push(layer.id);
			withSelection(context, page, [layer.id], () => {
				context.editor.updateLayer(layer.id, {
					visible: true,
					text: { ...text, font_size: fitted.fontSize }
				});
				context.editor.updateTransform(layer.id, {
					width: fitted.width,
					height: Math.ceil(fitted.height)
				});
			});
		}
	}
	return crowded;
}

export function findTemplate(
	templates: ImageEditorTemplate[],
	wanted: string
): ImageEditorTemplate {
	const id = wanted.replace(/^template:/, '');
	const found =
		templates.find((entry) => entry.id === id) ??
		templates.find((entry) => matches(entry.name, wanted));
	if (found) return found;
	throw new ImageActionError(
		'missing_target',
		`Template "${wanted}" does not exist; templates: ${templates
			.slice(0, 30)
			.map((entry) => `${entry.id} "${entry.name}"`)
			.join(', ')}`
	);
}

/** Copies pages with new ids, and says which layers each template slot became. */
function copyPages(document: ImageEditorDocument, pages: ImageEditorPage[]) {
	const slots = new Map<string, string[]>();
	const copies = pages.map((page) => {
		const size = imageEditorPageDimensions(document, page);
		const copy = {
			...cloneImageEditorPage(page, page.name),
			width_px: size.width,
			height_px: size.height
		};
		for (const slot of document.template_slots ?? []) {
			const index = page.layers.findIndex((layer) => layer.id === slot.target_id);
			if (index >= 0)
				slots.set(slot.name, [...(slots.get(slot.name) ?? []), copy.layers[index]!.id]);
		}
		return copy;
	});
	return { copies, slots };
}

async function createDesign(
	workspaceID: string,
	document: ImageEditorDocument
): Promise<{ project_id: string; name: string }> {
	const design = await createImageEditorDesign(workspaceID, {
		title: document.title,
		preset_key: document.preset_key,
		width_px: document.width_px,
		height_px: document.height_px
	});
	await saveImageEditorDesign(workspaceID, design.id, design.revision, document);
	return { project_id: design.id, name: document.title };
}

function requireWorkspace(context: ImageActionContext): ImageActionServices {
	if (!context.services || context.services.guestMode)
		throw new ImageActionError('unsupported', 'This needs a design saved in an OpenPost Workspace');
	return context.services;
}

const fillArgs = z.strictObject({
	template: z
		.string()
		.min(1)
		.optional()
		.describe('Template id or name (see library_search). Default: the pages of this design.'),
	page_ids: pageIDsArg.optional().describe('Pages to fill. Default: every page.'),
	values: fillValues.optional(),
	rows: z
		.array(fillValues)
		.min(1)
		.max(MAX_DESIGN_ROWS)
		.optional()
		.describe('One entry per card. Each row fills its own copy of the pages.'),
	as: z
		.enum(['pages', 'designs'])
		.default('pages')
		.describe(
			'pages keeps all rows in this design (35 pages at most); designs makes one new design per row.'
		),
	name: z
		.string()
		.min(1)
		.max(120)
		.optional()
		.describe('Name of the copies; {Layer name} takes a value of the row, {n} its number.')
});

function rowName(pattern: string | undefined, row: FillValues, index: number, fallback: string) {
	if (!pattern) return `${fallback} ${index + 1}`;
	return (
		pattern
			.replace(/\{([^}]+)\}/g, (_, key: string) => {
				if (key === 'n') return String(index + 1);
				const value = Object.entries(row).find(([name]) => matches(name, key))?.[1];
				return value instanceof Object
					? 'text' in value
						? value.text
						: value.media
					: (value ?? '');
			})
			.trim()
			.slice(0, 120) || `${fallback} ${index + 1}`
	);
}

function runFill(context: ImageActionContext, args: z.output<typeof fillArgs>) {
	const { editor } = context;
	const document = openDocument(context);
	if (!args.values && !args.rows && !args.template)
		invalidAction('design.fill needs values or rows');
	if (args.values && args.rows)
		invalidAction('Use values for one design, or rows for many, not both');
	const template = args.template ? findTemplate(context.resources.templates, args.template) : null;
	const source = template ? cloneImageEditorDocument(template.document) : document;
	const pattern = template
		? args.page_ids
			? source.pages.filter(
					(page) => args.page_ids!.includes(page.id) || args.page_ids!.includes(page.name)
				)
			: source.pages
		: findPages(context, args.page_ids);
	if (!pattern.length) invalidAction('page_ids names no page of the template');
	const rows = args.rows ?? [args.values ?? {}];

	if (args.as === 'designs') {
		requireWorkspace(context);
		const designs = rows.map((row, index) => {
			const { copies, slots } = copyPages(source, pattern);
			// The pages join the open design only while they are filled, so names, brand and fitting work.
			const before = editor.document;
			editor.mutate('Fill design', (draft) => {
				draft.pages = copies;
			});
			const crowded = fillPages(
				context,
				copies.map((page) => page.id),
				row,
				`rows[${index}]`,
				slots
			);
			const filled = cloneImageEditorDocument({
				...source,
				template_slots: undefined,
				title: rowName(args.name, row, index, template?.name ?? document.title).slice(0, 160),
				pages: openDocument(context).pages
			});
			editor.document = before;
			return { filled, crowded };
		});
		context.after(async () => {
			const created = [];
			for (const { filled } of designs)
				created.push(await createDesign(editor.workspaceID, filled));
			return { designs: created };
		});
		return {
			design_count: designs.length,
			does_not_fit: designs.flatMap(({ crowded }, row) => (crowded.length ? [{ row }] : []))
		};
	}

	const replaceBlank = Boolean(template) && isBlankDesign(document);
	const inPlace = !template;
	const added = pattern.length * (rows.length - (inPlace ? 1 : 0)) - (replaceBlank ? 1 : 0);
	requirePageRoom(context, Math.max(0, added));
	// Copies are taken before the first row changes the original.
	const cards = rows.map((_, index) =>
		inPlace && index === 0
			? { copies: pattern, slots: copyPagesSlots(source, pattern) }
			: copyPages(source, pattern)
	);
	const fresh = cards.slice(inPlace ? 1 : 0).flatMap((card) => card.copies);
	if (fresh.length)
		editor.mutate('Fill design', (draft) => {
			if (replaceBlank) {
				draft.pages = [];
				draft.width_px = source.width_px;
				draft.height_px = source.height_px;
				draft.preset_key = source.preset_key;
			}
			const last = inPlace
				? Math.max(...pattern.map((page) => draft.pages.findIndex((entry) => entry.id === page.id)))
				: draft.pages.length - 1;
			draft.pages.splice(last + 1, 0, ...fresh);
		});
	const results = cards.map((card, index) => {
		const ids = card.copies.map((page) => page.id);
		const label = args.rows ? `rows[${index}]` : 'values';
		const crowded = fillPages(context, ids, rows[index]!, label, card.slots);
		if (args.name)
			editor.mutate('Name pages', (draft) => {
				ids.forEach((id, position) => {
					const name = rowName(args.name, rows[index]!, index, '');
					draft.pages.find((page) => page.id === id)!.name =
						ids.length > 1 ? `${name} ${position + 1}` : name;
				});
			});
		return { page_ids: ids, ...(crowded.length && { does_not_fit: crowded }) };
	});
	context.show(results[0]!.page_ids[0]!);
	return {
		id: results[0]!.page_ids[0],
		page_ids: results.flatMap((entry) => entry.page_ids),
		...(results.some((entry) => 'does_not_fit' in entry) && { rows: results })
	};
}

function copyPagesSlots(document: ImageEditorDocument, pages: ImageEditorPage[]) {
	const slots = new Map<string, string[]>();
	for (const slot of document.template_slots ?? [])
		if (pages.some((page) => page.layers.some((layer) => layer.id === slot.target_id)))
			slots.set(slot.name, [slot.target_id]);
	return slots;
}

const textStyleValue = z.strictObject({
	name: z.string().trim().min(1).max(80),
	font: z.string().min(1).max(200).optional(),
	weight: z.number().int().min(100).max(900).optional(),
	italic: z.boolean().optional(),
	size: z.number().min(1).max(1000).optional(),
	color: colorArg.optional(),
	line_height: z.number().min(0.5).max(4).optional(),
	letter_spacing: z.number().min(-20).max(100).optional()
});

export const designActions = [
	imageAction({
		id: 'design.set',
		description:
			'Rename the design, or set how it exports: format, quality from 0.1 to 1, and the colour that replaces transparency in JPEG.',
		keywords: ['rename design', 'export format', 'png', 'jpeg', 'webp', 'gif', 'quality'],
		args: z.strictObject({
			title: z.string().trim().min(1).max(160).optional(),
			export_format: z.enum(['png', 'jpeg', 'webp', 'gif']).optional(),
			quality: z.number().min(0.1).max(1).optional(),
			matte_color: colorArg.optional()
		}),
		run(context, { title, export_format, quality, matte_color }) {
			if ([title, export_format, quality, matte_color].every((value) => value === undefined))
				invalidAction('design.set needs a field to change');
			const matte = matte_color === undefined ? undefined : resolveColor(context, matte_color);
			context.editor.mutate('Change design', (draft) => {
				if (title) draft.title = title;
				if (export_format) draft.export_defaults.format = export_format;
				if (quality !== undefined) draft.export_defaults.quality = quality;
				if (matte) draft.export_defaults.matte_color = matte;
			});
			return {};
		}
	}),
	imageAction({
		id: 'design.fill',
		description:
			'Replace texts and pictures by layer name in this design or a template, for one card (values) or a batch of rows (rows). Text shrinks to fit; the first row fills the existing page and extra rows add copies.',
		keywords: ['bulk', 'batch', 'mail merge', 'populate', 'cards', 'swap content', 'template fill'],
		args: fillArgs,
		load: loadFillResources,
		run: runFill
	}),
	imageAction({
		id: 'template.apply',
		description:
			'Add the pages of a template to this design, filled with values if given. A blank design is replaced. library_search lists templates, and library_inspect their slots and layers.',
		keywords: ['use template', 'load template', 'apply layout'],
		args: fillArgs.pick({ page_ids: true, values: true }).extend({ template: z.string().min(1) }),
		load: loadFillResources,
		run: (context, args) => runFill(context, { ...args, as: 'pages' })
	}),
	imageAction({
		id: 'template.save',
		description:
			'Save this design as a Workspace template. Layer names become the names design.fill uses.',
		keywords: ['create template', 'reusable design', 'save layout'],
		args: z.strictObject({
			name: z.string().trim().min(1).max(160),
			category: z.string().trim().min(1).max(80).default('Saved'),
			page_ids: pageIDsArg.optional()
		}),
		run(context, { name, category, page_ids }) {
			requireWorkspace(context);
			const pages = findPages(context, page_ids).map((page) => page.id);
			context.after(async () => {
				const document = cloneImageEditorDocument(openDocument(context));
				document.pages = document.pages.filter((page) => pages.includes(page.id));
				const template = await createImageEditorTemplate({
					workspace_id: context.editor.workspaceID,
					name,
					category,
					document
				});
				return { template_id: template.id };
			});
			return {};
		}
	}),
	imageAction({
		id: 'design.copies',
		description:
			'Make this design in other sizes and keep the original. as "designs" creates one new design per format; as "pages" adds pages here and returns their ids and layer maps. Example args: {"formats":["instagram-square","story-reel-slide","x-landscape"]}.',
		keywords: [
			'resize for platforms',
			'repurpose',
			'multi-size',
			'social sizes',
			'instagram',
			'linkedin',
			'youtube thumbnail'
		],
		args: z.strictObject({
			formats: z.array(formatArg).min(1).max(10),
			page_ids: pageIDsArg.optional(),
			mode: resizeModeArg.default('smart'),
			as: z.enum(['designs', 'pages']).default('designs')
		}),
		run(context, { formats, page_ids, mode, as }) {
			const { editor } = context;
			const ids = findPages(context, page_ids).map((page) => page.id);
			const sizes = formats.map((format) => ({
				...resolveSize(context, { format })!,
				name: context.resources.formats.find((entry) => entry.key === format)?.name ?? format
			}));
			if (as === 'pages') {
				requirePageRoom(context, ids.length * sizes.length);
				const added: ImageEditorPage[] = [];
				for (const { width, height, name } of sizes) {
					const before = new Set(openDocument(context).pages.map((page) => page.id));
					const result = resizeImageEditorPagesAsCopies(openDocument(context), ids, {
						width,
						height,
						mode,
						name
					});
					if (!result) return invalidAction('The copies do not fit in this design');
					editor.mutate('Resize into copies', (draft) => {
						draft.pages = result.document.pages;
					});
					added.push(...openDocument(context).pages.filter((page) => !before.has(page.id)));
				}
				context.show(added[0]!.id);
				return {
					id: added[0]!.id,
					page_ids: added.map((page) => page.id),
					pages: added.map(copiedPageSummary)
				};
			}
			requireWorkspace(context);
			context.after(async () => {
				const source = cloneImageEditorDocument(openDocument(context));
				source.pages = source.pages.filter((page) => ids.includes(page.id));
				const designs = [];
				for (const { width, height, name, key } of sizes) {
					const resized = resizeImageEditorDocument(source, { width, height, mode });
					designs.push({
						...(await createDesign(editor.workspaceID, {
							...resized,
							template_slots: undefined,
							title: `${source.title} · ${name}`.slice(0, 160),
							preset_key: key,
							// Page ids are unique across designs.
							pages: resized.pages.map((page) => cloneImageEditorPage(page, page.name))
						})),
						width_px: width,
						height_px: height
					});
				}
				return { designs };
			});
			return { design_count: sizes.length };
		}
	}),
	imageAction({
		id: 'design.check',
		description:
			'Look for text outside the page or safe area, too small for a phone, hard to read, overlapping, missing fonts, stretched or blurry pictures and uneven margins. Returns layer ids, one sentence and safe image_edit fixes. Changes nothing.',
		keywords: [
			'audit',
			'review',
			'inspect',
			'lint',
			'contrast',
			'overlap',
			'legibility',
			'safe area'
		],
		args: z.strictObject({ page_ids: pageIDsArg.optional() }),
		run(context, { page_ids }) {
			const ids = findPages(context, page_ids).map((page) => page.id);
			context.after(async () => {
				const checks = await checkOpenImageDesign(openDocument(context), ids);
				return { check_count: checks.length, checks };
			});
			return {};
		}
	}),
	imageAction({
		id: 'design.checkpoint',
		description: 'Save the design and keep a named version that can be restored later.',
		keywords: ['save version', 'snapshot', 'backup', 'milestone'],
		args: z.strictObject({ name: z.string().trim().min(1).max(120) }),
		run(context, { name }) {
			const services = requireWorkspace(context);
			const { editor } = context;
			context.after(async () => {
				if (!(await services.saveNow()))
					throw new ImageActionError(
						'save_failed',
						'The design could not be saved, so no version was kept'
					);
				const version = await createImageEditorCheckpoint(
					editor.workspaceID,
					editor.id,
					name,
					editor.revision
				);
				return { version_id: version.id };
			});
			return {};
		}
	}),
	imageAction({
		id: 'design.versions',
		description:
			'List saved versions, newest first, or go back to one with restore. Restoring keeps the state before it as a version of its own, and cannot be undone with undo.',
		keywords: ['history', 'restore version', 'revert', 'rollback'],
		args: z.strictObject({ restore: z.string().min(1).optional().describe('Version id.') }),
		run(context, { restore }) {
			const services = requireWorkspace(context);
			const { editor } = context;
			context.after(async () => {
				if (!restore) {
					const { revisions } = await queryImageEditorRevisions(editor.workspaceID, editor.id);
					return {
						versions: revisions.slice(0, 50).map((entry) => ({
							id: entry.id,
							name: entry.name,
							kind: entry.kind,
							created_at: entry.created_at
						}))
					};
				}
				if (!(await services.saveNow()))
					throw new ImageActionError(
						'save_failed',
						'The design could not be saved, so nothing was restored'
					);
				editor.replaceFromServer(
					await restoreImageEditorRevision(editor.workspaceID, editor.id, restore, editor.revision)
				);
				return { restored: restore };
			});
			return {};
		}
	}),
	imageAction({
		id: 'brand.apply',
		description:
			'Give pages the colours and fonts of the Workspace brand kit. palette chooses a light, dark or bold version.',
		keywords: ['rebrand', 'brand colors', 'brand fonts', 'theme', 'palette'],
		args: z.strictObject({
			page_ids: pageIDsArg.optional().describe('Default: every page.'),
			palette: z.enum(['light', 'dark', 'bold']).optional()
		}),
		run(context, { page_ids, palette }) {
			const { editor } = context;
			const kit = editor.brandKit;
			if (!kit)
				throw new ImageActionError(
					'missing_target',
					'This Workspace has no brand kit; brand.update makes one'
				);
			const variation = palette
				? imageEditorBrandPaletteVariations(kit, '#ffffff').find((entry) => entry.id === palette)
				: undefined;
			if (palette && !variation)
				invalidAction(`The brand kit has no colours for a ${palette} version`);
			const pages = findPages(context, page_ids);
			const changes = page_ids
				? pages.reduce(
						(sum, page) =>
							sum +
							withSelection(context, page, [], () => editor.applyBrand('page', variation?.palette)),
						0
					)
				: editor.applyBrand('all', variation?.palette);
			return { ids: pages.map((page) => page.id), change_count: changes };
		}
	}),
	imageAction({
		id: 'brand.update',
		description:
			'Add or change entries of the Workspace brand kit, matched by name: colours, text styles, logos and page backgrounds. remove deletes entries by name. Everyone in the Workspace gets the change; designs that exist stay as they are.',
		keywords: ['brand kit', 'brand colors', 'brand fonts', 'logo', 'palette'],
		args: z.strictObject({
			name: z.string().trim().min(1).max(120).optional(),
			colors: z
				.array(z.strictObject({ name: z.string().trim().min(1).max(80), value: colorArg }))
				.max(50)
				.optional(),
			text_styles: z.array(textStyleValue).max(30).optional(),
			logos: z
				.array(z.strictObject({ name: z.string().trim().min(1).max(80), media: mediaArg }))
				.max(20)
				.optional(),
			backgrounds: z.array(colorArg).max(20).optional().describe('Replaces the page colours.'),
			remove: z.array(z.string().min(1)).max(50).optional()
		}),
		run(context, args) {
			const services = requireWorkspace(context);
			const { editor } = context;
			const kit = editor.brandKit;
			if (!kit?.can_edit || !services)
				throw new ImageActionError('locked', 'The brand kit cannot be changed with this access');
			const upsert = <T extends { id: string; name: string }>(
				list: readonly T[],
				entries: T[]
			): T[] => {
				const next = list.filter(
					(entry) => !args.remove?.some((name) => matches(entry.name, name))
				);
				for (const entry of entries) {
					const index = next.findIndex((existing) => matches(existing.name, entry.name));
					if (index < 0) next.push(entry);
					else next[index] = { ...entry, id: next[index]!.id };
				}
				return next;
			};
			const next = {
				...kit,
				name: args.name ?? kit.name,
				colors: upsert(
					kit.colors,
					(args.colors ?? []).map((color) => ({
						id: crypto.randomUUID(),
						name: color.name,
						value: resolveColor(context, color.value).slice(0, 7)
					}))
				),
				text_styles: upsert(
					kit.text_styles,
					(args.text_styles ?? []).map((style) => {
						const existing = kit.text_styles.find((entry) => matches(entry.name, style.name));
						const weight = style.weight ?? existing?.font_weight ?? 600;
						const italic = style.italic ?? existing?.font_style === 'italic';
						return {
							id: crypto.randomUUID(),
							name: style.name,
							...(style.font
								? resolveFont(context, style.font, weight, italic ? 'italic' : 'normal')
								: {
										font_family: existing?.font_family ?? 'Geist Variable',
										font_asset_id: existing?.font_asset_id
									}),
							font_weight: weight,
							font_style: italic ? 'italic' : 'normal',
							font_size: style.size ?? existing?.font_size ?? 48,
							color: style.color
								? resolveColor(context, style.color).slice(0, 7)
								: (existing?.color ?? '#111827'),
							line_height: style.line_height ?? existing?.line_height ?? 1.15,
							letter_spacing: style.letter_spacing ?? existing?.letter_spacing ?? 0
						};
					})
				),
				logos: upsert(
					kit.logos,
					(args.logos ?? []).map((logo) => ({
						id: crypto.randomUUID(),
						name: logo.name,
						media_id: resolveMedia(context, logo.media).id
					}))
				),
				backgrounds:
					args.backgrounds?.map((color) => resolveColor(context, color).slice(0, 7)) ??
					kit.backgrounds
			};
			context.after(async () => {
				const saved = await saveImageEditorBrandKit(next);
				editor.setBrandKit(saved);
				return { brand_kit_revision: saved.revision };
			});
			return {};
		}
	}),
	imageAction({
		id: 'effects.save',
		description:
			'Keep the shadows, border and blend mode of a layer as a named effect for the Workspace.',
		keywords: ['save preset', 'shadow preset', 'border preset', 'style preset'],
		args: z.strictObject({ name: z.string().trim().min(1).max(80), layer_id: layerIDArg }),
		run(context, { name, layer_id }) {
			requireWorkspace(context);
			const { editor } = context;
			const { layer } = findLayer(context, layer_id);
			const existing = editor.brandKit?.effect_presets?.find((entry) => matches(entry.name, name));
			const id = existing?.id ?? crypto.randomUUID();
			const effects = structuredClone(layer.effects ?? defaultLayerEffects());
			context.after(async () => {
				editor.setBrandKit(
					await saveImageEditorEffectPreset(editor.workspaceID, { id, name, effects })
				);
				return { effect_id: id };
			});
			return {};
		}
	}),
	imageAction({
		id: 'effects.delete',
		description:
			'Delete a saved effect of the Workspace by name or id. Layers that use it stay as they are.',
		keywords: ['remove preset', 'delete style preset'],
		args: z.strictObject({ name: z.string().min(1) }),
		run(context, { name }) {
			requireWorkspace(context);
			const { editor } = context;
			const preset = editor.brandKit?.effect_presets?.find(
				(entry) => entry.id === name || matches(entry.name, name)
			);
			if (!preset) return invalidAction(`Effect "${name}" does not exist`);
			context.after(async () => {
				editor.setBrandKit(await deleteImageEditorEffectPreset(editor.workspaceID, preset.id));
				return { effect_id: preset.id };
			});
			return {};
		}
	})
];

/** Plain words are looked up as pictures only where the layer of that name is one. */
async function loadFillResources(
	loader: {
		media: (references: string[]) => Promise<void>;
		templates: () => Promise<ImageEditorTemplate[]>;
	},
	args: Record<string, unknown>,
	editor: ImageActionContext['editor']
): Promise<void> {
	const parsed = fillArgs.partial().loose().safeParse(args);
	if (!parsed.success) return;
	const { template, values, rows } = parsed.data;
	let pages = editor.document?.pages ?? [];
	if (template) {
		const templates = await loader.templates();
		const found = templates.find(
			(entry) => entry.id === template.replace(/^template:/, '') || matches(entry.name, template)
		);
		pages = found?.document.pages ?? [];
	}
	const pictures = pages.flatMap((page) =>
		page.layers.flatMap((layer) => (layer.image ? [layer.name, layer.id] : []))
	);
	await loader.media(
		[...(rows ?? []), ...(values ? [values] : [])].flatMap((row) =>
			Object.entries(row).flatMap(([name, value]) =>
				!(value instanceof Object) && value && pictures.some((picture) => matches(picture, name))
					? [value]
					: []
			)
		)
	);
}
