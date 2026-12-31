/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operation results are the open JSON records of the MCP contract. */
import { m } from '#lib/paraglide/messages.js';
import { EditorAgentOperationError, type EditorAgentConnection } from '../browser-relay';
import { agentArgumentSchema } from '../argument-schema';
import { imageActions } from '#lib/image-editor/actions/registry.ts';
import { cloneImageEditorDocument } from '#lib/image-editor/document.ts';
import type { ImageEditorController } from '#lib/image-editor/editor.svelte.ts';
import { renderImageEditorPreview } from '#lib/image-editor/static-renderer.ts';
import type { ImageEditorLayer, ImageEditorPage } from '#lib/image-editor/types.ts';
import { compactImagePages } from '../image-inspect';
import { touchedIDs } from './call-targets';
import {
	commandsForSelection,
	listedCommands,
	type ChatCommand,
	type ChatSelectionKind
} from './listed-commands';
import type { ChatEditor, ChatSelection } from './types';

const LISTED_PAGES = 5;

function kindOf(layer: ImageEditorLayer): ChatSelectionKind | undefined {
	if (layer.text) return 'text';
	if (layer.image) return 'picture';
	return layer.shape ? 'shape' : undefined;
}

function commands(): ChatCommand[] {
	return imageActions.map(({ id, description, args }) => ({
		id,
		about: description,
		args: agentArgumentSchema(args)
	}));
}

export function createImageChatEditor(options: {
	editor: ImageEditorController;
	handle: EditorAgentConnection['handle'];
	upload: (file: File) => Promise<{ id: string; name: string }>;
	/** Saves the picture of a page to Media for a while, as an input. */
	savePage: (page: ImageEditorPage) => Promise<string>;
}): ChatEditor {
	const { editor, handle } = options;
	const pages = () => editor.document?.pages ?? [];

	function selection(): ChatSelection | null {
		const layers = editor.selectedLayers;
		const [first] = layers;
		if (!first) return null;
		return {
			key: layers.map((layer) => layer.id).join(),
			label:
				layers.length > 1
					? m.common_selected({ count: layers.length })
					: first.text?.text.replaceAll(/\s+/g, ' ').trim() || first.name,
			kind: kindOf(first)
		};
	}

	const run: ChatEditor['run'] = (request) =>
		handle({
			id: request.id,
			operation: request.operation,
			arguments: { ...request.arguments, project_id: editor.id },
			status: 'running'
		});

	const revision = async () =>
		(await run({ id: crypto.randomUUID(), operation: 'editor_context', arguments: {} })).revision;

	return {
		kind: 'image',
		get projectID() {
			return editor.id;
		},
		selection,
		commands: async () => listedCommands('image', commands()),
		async facts(selected) {
			const { document } = editor;
			if (!document) return '';
			const chosen = selected ? selection() : null;
			const open = document.pages.findIndex((page) => page.id === editor.activePageID);
			// The page on screen and its neighbours; other pages by name.
			const from = Math.max(0, Math.min(open - 2, document.pages.length - LISTED_PAGES));
			const near = document.pages.slice(from, from + LISTED_PAGES);
			const others = document.pages.filter((page) => !near.includes(page));
			return [
				`"${document.title}", ${document.pages.length} ${document.pages.length === 1 ? 'page' : 'pages'}`,
				`On screen: page ${editor.activePageID}`,
				chosen
					? `Selected: ${editor.selectedLayers.map((layer) => `${layer.id} "${layer.name}"`).join(', ')}`
					: 'Nothing is selected',
				...compactImagePages(document, near).map(
					(page) =>
						`Page ${page.id} "${page.name}" ${page.size}, background ${page.background}. Layers, back to front:\n${page.layers.join('\n') || 'none'}`
				),
				others.length
					? `Other pages: ${others.map((page) => `${page.id} "${page.name}"`).join(', ')}`
					: '',
				chosen?.kind
					? `Commands that fit the selection:\n${commandsForSelection('image', chosen.kind, commands())}`
					: ''
			]
				.filter(Boolean)
				.join('\n');
		},
		run,
		place(request, result) {
			for (const id of touchedIDs(request, result)) {
				const page = pages().find((entry) => entry.layers.some((layer) => layer.id === id));
				if (page) return { page: page.id, item: id };
				if (pages().some((entry) => entry.id === id)) return { page: id };
			}
			return { page: editor.activePageID };
		},
		reveal(place) {
			const page = pages().find((entry) => entry.id === place.page);
			if (!page) return;
			editor.activePageID = page.id;
			editor.selectedLayerIDs = [];
			if (place.item && page.layers.some((layer) => layer.id === place.item))
				editor.selectLayer(place.item);
		},
		capture() {
			const document = editor.document && cloneImageEditorDocument(editor.document);
			const open = editor.activePageID;
			return async (place) => {
				const page =
					document?.pages.find((entry) => entry.id === place?.page) ??
					document?.pages.find((entry) => entry.id === open);
				if (!document || !page)
					throw new EditorAgentOperationError('render_unavailable', 'There is nothing to draw');
				return renderImageEditorPreview(document, page);
			};
		},
		measure() {
			const filled = pages()
				.filter((page) => page.layers.length > 0)
				.map((page) => page.id);
			const total = pages().length;
			return () => {
				const left = new Set(pages().map((page) => page.id));
				const removed = filled.filter((id) => !left.has(id)).length;
				return removed > 0 ? { kind: 'pages', removed, total } : null;
			};
		},
		async undo(edits) {
			const first = edits[0];
			const last = edits.at(-1);
			if (!first || !last) return 'already';
			const now = await revision();
			if (now !== last.after) return now === first.before ? 'already' : 'changed';
			if (!editor.canUndo) return 'gone';
			for (const edit of edits.toReversed()) {
				if ((await revision()) !== edit.after || !editor.canUndo) return 'changed';
				editor.undo();
			}
			return 'undone';
		},
		async standing(edits) {
			const now = await revision();
			if (now === edits[0]?.before) return 'undone';
			return now === edits.at(-1)?.after ? 'applied' : 'gone';
		},
		attach: options.upload,
		async source(reference) {
			if (reference === 'page' || reference.startsWith('page:')) {
				const id = reference.slice('page:'.length) || editor.activePageID;
				const page = pages().find((entry) => entry.id === id);
				if (!page) throw new Error(`There is no page ${id}`);
				return options.savePage(page);
			}
			const layer = pages()
				.flatMap((page) => page.layers)
				.find((entry) => entry.id === reference);
			if (layer && !layer.image)
				throw new Error(`${reference} is not a picture. Use "page" for the page as it looks.`);
			return layer?.image?.media_id ?? reference;
		},
		destination({ layer_id, page_id, background }) {
			const page = pages().find((entry) =>
				layer_id
					? entry.layers.some((layer) => layer.id === layer_id && layer.image)
					: entry.id === (page_id ?? editor.activePageID)
			);
			if (!page) throw new Error(`${layer_id ?? page_id} is not in this design`);
			return { layer_id, page_id: page.id, background };
		},
		async add(mediaIDs, { layer_id, page_id, background }) {
			editor.refreshMediaLibrary();
			return {
				id: crypto.randomUUID(),
				operation: 'image_edit',
				arguments: {
					actions: mediaIDs.map((media, index) => {
						if (layer_id && index === 0)
							return { kind: 'image.replace', args: { layer_id, media } };
						if (background && index === 0)
							return {
								kind: 'page.background',
								args: { page_ids: [page_id], background: { image: media } }
							};
						return { kind: 'image.add', args: { media, page_id } };
					})
				}
			};
		}
	};
}
