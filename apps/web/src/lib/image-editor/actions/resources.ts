/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type -- Reads agent arguments before their schema has parsed them, only to know what to load. */
/* Loads the pictures, fonts, formats and templates that a list of actions names. */
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { queryImageEditorConfig, queryImageEditorTemplates } from '#lib/query/image-editor.ts';
import { queryLibraryMedia, queryMediaMetadata } from '#lib/query/media.ts';
import type { ImageEditorController } from '../editor.svelte';
import type { ImageEditorTextValue } from '../types';
import { documentTexts, loadImageTextMeasurer } from './browser';
import { openPostDesignFonts } from '#lib/design-fonts.ts';
import { findImageAction } from './registry';
import {
	ImageActionError,
	type ImageActionLoader,
	type ImageActionMedia,
	type ImageActionResources,
	type TextMeasurer
} from './types';

interface RawAction {
	kind: string;
	args: unknown;
}

const MEDIA_KEYS = new Set(['media', 'media_id', 'image']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function collect(value: unknown, keys: ReadonlySet<string>, found: Set<string>): void {
	if (Array.isArray(value)) for (const entry of value) collect(entry, keys, found);
	else if (value && typeof value === 'object')
		for (const [key, entry] of Object.entries(value)) {
			if (keys.has(key) && typeof entry === 'string' && entry && !entry.startsWith('$'))
				found.add(entry);
			else collect(entry, keys, found);
		}
}

interface FoundMedia {
	id: string;
	mime_type?: string;
	original_filename?: string;
	width?: number;
	height?: number;
}

async function admitted(media: FoundMedia, reference: string): Promise<ImageActionMedia> {
	if (!media.mime_type?.startsWith('image/'))
		throw new ImageActionError('missing_source', `"${reference}" is not a picture`);
	const details = {
		id: media.id,
		name: (media.original_filename ?? '').replace(/\.[a-z0-9]+$/i, '') || 'Image',
		animated: media.mime_type === 'image/gif'
	};
	if (media.width && media.height) return { ...details, width: media.width, height: media.height };
	const response = await fetch(getAuthenticatedMediaURL(`/media/${media.id}`), {
		credentials: 'include'
	});
	if (!response.ok)
		throw new ImageActionError('missing_source', `Image media ${media.id} cannot be decoded`);
	const bitmap = await createImageBitmap(await response.blob());
	try {
		return { ...details, width: bitmap.width, height: bitmap.height };
	} finally {
		bitmap.close();
	}
}

async function findMediaByName(workspaceID: string, name: string): Promise<FoundMedia> {
	const stem = name.replace(/\.[a-z0-9]+$/i, '');
	const results = await queryLibraryMedia(workspaceID, stem, 'image');
	const wanted = name.toLocaleLowerCase();
	const exact = results.filter((item) => {
		const file = item.original_filename.toLocaleLowerCase();
		return file === wanted || file.replace(/\.[a-z0-9]+$/, '') === wanted;
	});
	const matches = exact.length ? exact : results;
	if (matches.length === 1 || exact.length) return matches[0]!;
	throw new ImageActionError(
		'missing_source',
		matches.length
			? `"${name}" matches ${matches.length} pictures; use an id: ${matches
					.slice(0, 6)
					.map((item) => `${item.id} "${item.original_filename}"`)
					.join(', ')}`
			: `Picture "${name}" is not in the media library. Upload a file on this computer with "openpost media upload <file>" in a shell, or a public link with upload_media_from_url`
	);
}

/** Fetches media once per reference. Problems are kept, and reported by the action that uses them. */
async function loadActionMedia(
	workspaceID: string,
	references: Iterable<string>,
	media: ImageActionResources['media']
): Promise<void> {
	const missing = [...new Set(references)].filter((reference) => !media.has(reference));
	if (!missing.length) return;
	const ids = missing.filter((reference) => UUID.test(reference));
	const byID = new Map(
		ids.length
			? (await queryMediaMetadata(workspaceID, ids, { force: true })).media.map(
					(item) => [item.id, item] as const
				)
			: []
	);
	await Promise.all(
		missing.map(async (reference) => {
			try {
				const found = UUID.test(reference)
					? byID.get(reference)
					: await findMediaByName(workspaceID, reference);
				if (!found)
					throw new ImageActionError(
						'missing_source',
						`Image media ${reference} is unavailable in this Workspace`
					);
				media.set(reference, await admitted(found, reference));
			} catch (error) {
				media.set(
					reference,
					error instanceof ImageActionError
						? error
						: new ImageActionError('missing_source', `"${reference}" could not be loaded`)
				);
			}
		})
	);
}

export async function loadActionResources(
	editor: ImageEditorController,
	actions: RawAction[]
): Promise<{ resources: ImageActionResources; measure: TextMeasurer }> {
	const resources: ImageActionResources = { media: new Map(), formats: [], templates: [] };
	const references = new Set<string>();
	const formats = new Set<string>();
	const fonts = new Set<string>();
	for (const { args } of actions) {
		collect(args, MEDIA_KEYS, references);
		collect(args, new Set(['format']), formats);
		collect(args, new Set(['font']), fonts);
	}
	const loader: ImageActionLoader = {
		media: (names) => loadActionMedia(editor.workspaceID, names, resources.media),
		templates: async () =>
			(resources.templates = await queryImageEditorTemplates(editor.workspaceID))
	};
	await loadActionMedia(editor.workspaceID, references, resources.media);
	if (formats.size || actions.some(({ kind }) => kind === 'design.copies'))
		resources.formats = (await queryImageEditorConfig()).presets ?? [];
	for (const { kind, args } of actions) {
		const load = findImageAction(kind)?.load;
		if (!load || !args || typeof args !== 'object') continue;
		// SAFETY: a loader parses what it reads; anything but an object has nothing to load.
		await load(loader, args as Record<string, unknown>, editor);
	}
	return {
		resources,
		measure: await loadImageTextMeasurer(possibleFonts(editor, resources, fonts))
	};
}

/** Measuring is synchronous, so every font a list might use is ready before it starts. */
function possibleFonts(
	editor: ImageEditorController,
	resources: ImageActionResources,
	names: ReadonlySet<string>
): Pick<ImageEditorTextValue, 'font_family' | 'font_asset_id' | 'font_weight' | 'font_style'>[] {
	const plain = { font_style: 'normal' as const, font_asset_id: undefined };
	const kit = editor.brandKit;
	const wanted = [...names].map((name) => name.toLowerCase());
	return [
		...[400, 500, 600, 700, 800].map((font_weight) => ({
			...plain,
			font_family: 'Geist Variable',
			font_weight
		})),
		...openPostDesignFonts
			.filter(
				(font) =>
					wanted.includes(font.label.toLowerCase()) || wanted.includes(font.family.toLowerCase())
			)
			.flatMap((font) =>
				[400, 600, 700, 800].map((font_weight) => ({
					...plain,
					font_family: font.family,
					font_weight
				}))
			),
		...(kit?.fonts ?? []).map((font) => ({
			font_family: font.family,
			font_asset_id: font.media_id,
			font_weight: font.weight,
			font_style: font.style
		})),
		...(kit?.text_styles ?? []).map((style) => ({
			font_family: style.font_family,
			font_asset_id: style.font_asset_id,
			font_weight: style.font_weight,
			font_style: style.font_style === 'italic' ? ('italic' as const) : ('normal' as const)
		})),
		...(editor.document ? documentTexts(editor.document) : []),
		...resources.templates.flatMap((template) => documentTexts(template.document))
	];
}
