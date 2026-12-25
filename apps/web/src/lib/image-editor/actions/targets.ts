/* Finds the pages and layers an action names, and lends the controller its selection. */
import { imageEditorPageDimensions } from '../page-dimensions';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from '../types';
import type { Size } from './layout';
import {
	ImageActionError,
	invalidAction,
	type ActionLayer,
	type ImageActionContext
} from './types';

export function openDocument(context: ImageActionContext): ImageEditorDocument {
	if (!context.editor.document)
		throw new ImageActionError('editor_unavailable', 'No design is open');
	return context.editor.document;
}

export function findPage(context: ImageActionContext, id?: string): ImageEditorPage {
	const document = openDocument(context);
	const wanted = id ?? context.editor.activePageID;
	const page = document.pages.find((candidate) => candidate.id === wanted);
	if (page) return page;
	const named = document.pages.filter((candidate) => candidate.name === wanted);
	if (named.length === 1) return named[0]!;
	throw new ImageActionError(
		'missing_target',
		`Page ${wanted} does not exist; pages: ${document.pages.map((entry) => entry.id).join(', ')}`
	);
}

export function findPages(context: ImageActionContext, ids?: string[]): ImageEditorPage[] {
	return ids ? ids.map((id) => findPage(context, id)) : [...openDocument(context).pages];
}

export function pageSize(context: ImageActionContext, page: ImageEditorPage): Size {
	return imageEditorPageDimensions(openDocument(context), page);
}

export function effectivelyLocked(
	layerID: string,
	layers: ReadonlyArray<{ id: string; parent_id?: string; locked: boolean }>
): boolean {
	let current = layers.find((layer) => layer.id === layerID);
	const visited = new Set<string>();
	while (current) {
		if (current.locked) return true;
		if (!current.parent_id || visited.has(current.parent_id)) return false;
		visited.add(current.parent_id);
		current = layers.find((layer) => layer.id === current?.parent_id);
	}
	return false;
}

function namesMatch(left: string, right: string): boolean {
	return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

/** An id anywhere in the design, or a name; a name on the page in question wins. */
export function findLayer(
	context: ImageActionContext,
	reference: string,
	preferredPage?: ImageEditorPage
): ActionLayer {
	const document = openDocument(context);
	for (const page of document.pages) {
		const layer = page.layers.find((candidate) => candidate.id === reference);
		if (layer) return { page, layer };
	}
	const onScreen = preferredPage ?? findPage(context);
	const search = (pages: ImageEditorPage[]): ActionLayer[] =>
		pages.flatMap((page) =>
			page.layers.flatMap((layer) => (namesMatch(layer.name, reference) ? [{ page, layer }] : []))
		);
	const near = search([onScreen]);
	const matches = near.length || preferredPage ? near : search(document.pages);
	if (matches.length === 1) return matches[0]!;
	if (matches.length > 1)
		throw new ImageActionError(
			'missing_target',
			`"${reference}" names ${matches.length} layers; use an id: ${matches
				.slice(0, 8)
				.map((match) => match.layer.id)
				.join(', ')}`
		);
	throw new ImageActionError(
		'missing_target',
		`Layer ${reference} does not exist. Page ${onScreen.id} has: ${
			onScreen.layers
				.slice(0, 20)
				.map((layer) => `${layer.id} "${layer.name}"`)
				.join(', ') || 'no layers'
		}`
	);
}

/** The layers an action changes. Locked ones are an error, so the agent learns why nothing moved. */
export function editableLayers(context: ImageActionContext, references: string[]): ActionLayer[] {
	const found = references.map((reference) => findLayer(context, reference));
	const unique = found.filter(
		(entry, index) => found.findIndex((other) => other.layer.id === entry.layer.id) === index
	);
	const locked = unique.filter(({ page, layer }) => effectivelyLocked(layer.id, page.layers));
	if (locked.length)
		throw new ImageActionError(
			'locked',
			`Layer ${locked.map(({ layer }) => `${layer.id} "${layer.name}"`).join(', ')} is locked; unlock it with layer.set {"locked":false}`
		);
	return unique;
}

export function samePage(layers: ActionLayer[], id: string): ImageEditorPage {
	const page = layers[0]?.page;
	if (!page || layers.some((entry) => entry.page.id !== page.id))
		invalidAction(`${id} needs layers from one page`);
	return page;
}

/** Runs a controller method that works on the open page and its selection. */
export function withSelection<T>(
	context: ImageActionContext,
	page: ImageEditorPage,
	layerIDs: string[],
	run: () => T
): T {
	const { editor } = context;
	if (editor.activePageID !== page.id) editor.activePageID = page.id;
	editor.selectedLayerIDs = layerIDs;
	return run();
}

export function layersByPage(layers: ActionLayer[]): Map<ImageEditorPage, string[]> {
	const pages = new Map<ImageEditorPage, string[]>();
	for (const { page, layer } of layers) pages.set(page, [...(pages.get(page) ?? []), layer.id]);
	return pages;
}

/** Changes one layer through the controller, whichever page it is on. */
export function changeLayer(
	context: ImageActionContext,
	{ page, layer }: ActionLayer,
	updates: Partial<ImageEditorLayer>
): void {
	withSelection(context, page, [layer.id], () => context.editor.updateLayer(layer.id, updates));
}
