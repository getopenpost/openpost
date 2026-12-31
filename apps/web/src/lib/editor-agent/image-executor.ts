/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters, anti-slop/require-safety-comment-for-type-assertion -- This browser executor validates MCP JSON fields before applying typed Image Editor controller actions. */
import { IMAGE_EDITOR_LIMITS, type ImageEditorDocument } from '#lib/image-editor/types.ts';
import type { ImageEditorController } from '#lib/image-editor/editor.svelte.ts';
import {
	EditorAgentOperationError,
	editorAuthoredRevision,
	editorCanonicalJSON,
	type EditorAgentRequest,
	wantsEverything,
	withCurrentRevision
} from './browser-relay';
import { imageEditorPageDimensions } from '#lib/image-editor/page-dimensions.ts';
import { renderImageEditorPage } from '#lib/image-editor/static-renderer.ts';
import { renderImagePagePreview } from './image-preview';
import { queryMediaMetadata } from '#lib/query/media.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import {
	cancelEditorExport,
	editorExportStatus,
	startEditorExport,
	waitForEditorExportStatus
} from './export-jobs';
import { queryImageEditorTemplates, queryImageEditorBrandKit } from '#lib/query/image-editor.ts';
import { createImageEditorTemplate } from '#lib/image-editor/api.ts';
import { queryEditorPreferences, type EditorStyleDefinition } from './preferences';
import { observedStyle, imageStylePatch, validateStyleFont } from './style';
import { cloneImageEditorDocument, cloneImageEditorPage } from '#lib/image-editor/document.ts';
import { imageActions } from '#lib/image-editor/actions/registry.ts';
import {
	MAX_IMAGE_ACTIONS,
	runImageActions,
	type ActionProblem
} from '#lib/image-editor/actions/run.ts';
import { checkOpenImageDesign } from '#lib/image-editor/actions/browser.ts';
import { effectivelyLocked } from '#lib/image-editor/actions/targets.ts';
import { ImageActionError, type ImageActionServices } from '#lib/image-editor/actions/types.ts';
import { agentArgumentSchema } from './argument-schema';
import { compactImagePages } from './image-inspect';
import { readImageAction } from './image-legacy-actions';
import { handleImageProjectRequest } from './image-projects';
import { renderImagePageSheet } from './image-sheet';
import { commandLines } from './signature';

interface ImageAgentChange {
	before: string;
	after: string;
}

/** What agents changed, newest last. Undo walks back only while nothing else came after. */
interface ImageAgentHistory {
	done: ImageAgentChange[];
	undone: ImageAgentChange[];
}

const agentHistories = new WeakMap<ImageEditorController, ImageAgentHistory>();

function agentHistory(editor: ImageEditorController): ImageAgentHistory {
	const history = agentHistories.get(editor) ?? { done: [], undone: [] };
	agentHistories.set(editor, history);
	return history;
}

function recordAgentChange(editor: ImageEditorController, before: string, after: string): void {
	if (before === after) return;
	const history = agentHistory(editor);
	history.done.push({ before, after });
	history.undone = [];
}

function undoableChange(editor: ImageEditorController, revision: string) {
	const change = agentHistory(editor).done.at(-1);
	return change?.after === revision && editor.canUndo ? change : undefined;
}

function redoableChange(editor: ImageEditorController, revision: string) {
	const change = agentHistory(editor).undone.at(-1);
	return change?.before === revision && editor.canRedo ? change : undefined;
}

function authoredImageJSON(editor: ImageEditorController): string {
	if (!editor.document) return 'null';
	const document = cloneImageEditorDocument(editor.document);
	for (const page of document.pages) {
		delete page.preview_media_id;
		delete page.latest_export_media_id;
		for (const layer of page.layers) {
			if (layer.image && !layer.image.intrinsic_pending) delete layer.image.intrinsic_pending;
		}
	}
	return editorCanonicalJSON(document);
}

function documentFonts(
	document: NonNullable<ImageEditorController['document']>
): Array<{ id: string; family: string }> {
	return document.pages.flatMap((page) =>
		page.layers.flatMap((layer) =>
			layer.text?.font_asset_id
				? [{ id: layer.text.font_asset_id, family: layer.text.font_family }]
				: []
		)
	);
}

function invalid(message: string): never {
	throw new EditorAgentOperationError('invalid_operation', message);
}

function stringValue(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim()) invalid(`${name} is required`);
	return value;
}

function changedIDs(results: Record<string, unknown>[]): string[] {
	return [
		...new Set(
			results.flatMap(({ id, ids }) => [
				...(typeof id === 'string' ? [id] : []),
				...(Array.isArray(ids) ? ids.filter((entry) => typeof entry === 'string') : [])
			])
		)
	];
}

function requireLayer(editor: ImageEditorController, id: string) {
	const layer = editor.activePage?.layers.find((entry) => entry.id === id);
	if (!layer)
		throw new EditorAgentOperationError(
			'missing_target',
			`Layer ${id} is not on the page on screen`
		);
	if (editor.isLayerLocked(id))
		throw new EditorAgentOperationError('locked', `Layer ${id} is locked`);
	return layer;
}

/** The pages a request names: all, several, one, or the page on screen. */
function requestedPages(editor: ImageEditorController, args: Record<string, unknown>): string[] {
	const { pages } = editor.document!;
	if (args.all_pages === true) return pages.map((page) => page.id);
	const ids = Array.isArray(args.page_ids) ? args.page_ids : [args.page_id ?? editor.activePageID];
	return ids.map((entry) => {
		const id = stringValue(entry, 'page_id');
		if (!pages.some((page) => page.id === id))
			throw new EditorAgentOperationError('missing_target', `Page ${id} does not exist`);
		return id;
	});
}

/** One error for the whole list, so an agent can repair every action before it tries again. */
function problemsError(problems: ActionProblem[]): EditorAgentOperationError {
	const lines = problems
		.slice(0, 30)
		.map(({ index, kind, message }) => `actions[${index}] ${kind}: ${message}`);
	if (problems.length > lines.length) lines.push(`and ${problems.length - lines.length} more`);
	return new EditorAgentOperationError(
		problems[0]!.code,
		`${problems.length === 1 ? '' : `${problems.length} problems, nothing changed. `}${lines.join(' | ')}`
	);
}

/** Pages checked and shown after one edit. A larger design has design.check and all_pages. */
const REVIEWED_PAGES = 4;
const REVIEWED_FINDINGS = 12;

/** What an agent would otherwise ask for next: the problems of the pages it changed, and a look. */
async function reviewChangedPages(
	before: ImageEditorDocument,
	after: ImageEditorDocument,
	wantsPreview: boolean
): Promise<Record<string, unknown>> {
	const old = new Map(before.pages.map((page) => [page.id, editorCanonicalJSON(page)]));
	const changed = after.pages.filter((page) => old.get(page.id) !== editorCanonicalJSON(page));
	const ids = changed.map((page) => page.id);
	const preview =
		!wantsPreview || !ids.length
			? {}
			: await (
					ids.length === 1
						? renderImagePagePreview(after, changed[0]!)
						: renderImagePageSheet(after, ids)
				).catch(() => ({ preview_error: 'The page could not be drawn' }));
	if (!ids.length || ids.length > REVIEWED_PAGES) return preview;
	// The edit is already kept, so a check that fails must not look like a failed edit.
	const found = await checkOpenImageDesign(after, ids).catch(() => null);
	if (!found) return preview;
	return {
		...preview,
		checks: found.slice(0, REVIEWED_FINDINGS).map(({ page_id, ...finding }) => ({
			...(ids.length > 1 && { page_id }),
			...finding
		})),
		...(found.length > REVIEWED_FINDINGS && { more_checks: found.length - REVIEWED_FINDINGS })
	};
}

function pixelSize(document: ImageEditorDocument, pageID: string) {
	const page = document.pages.find(({ id }) => id === pageID)!;
	const { width, height } = imageEditorPageDimensions(document, page);
	return { width_px: width, height_px: height };
}

function commandEntries(query: string) {
	const words = query
		.toLocaleLowerCase()
		.split(/[\s,]+/)
		.filter(Boolean);
	// Commands asked for by name come alone, not with every command that mentions them.
	const named = imageActions.filter(({ id }) => words.includes(id.toLocaleLowerCase()));
	if (named.length && named.length === new Set(words).size) return named;
	return imageActions.filter(({ id, description, keywords }) => {
		const text = `${id} ${description} ${(keywords ?? []).join(' ')}`.toLocaleLowerCase();
		return words.every((word) => text.includes(word));
	});
}

export async function handleImageAgentRequest(
	editor: ImageEditorController,
	incoming: EditorAgentRequest,
	services: ImageActionServices
): Promise<Record<string, unknown>> {
	try {
		return await handleRequest(editor, incoming, services);
	} catch (error) {
		if (error instanceof ImageActionError)
			throw new EditorAgentOperationError(error.code, error.message);
		throw error;
	}
}

async function handleRequest(
	editor: ImageEditorController,
	incoming: EditorAgentRequest,
	services: ImageActionServices
): Promise<Record<string, unknown>> {
	if (!editor.document || !editor.canEdit)
		throw new EditorAgentOperationError('editor_unavailable', 'Image design is not editable');
	const projects = await handleImageProjectRequest(
		incoming,
		{ workspaceID: editor.workspaceID, openID: editor.id },
		services
	);
	if (projects) return projects;
	const startingJSON = authoredImageJSON(editor);
	const revision = await editorAuthoredRevision(JSON.parse(startingJSON));
	const request = withCurrentRevision(incoming, revision);
	switch (request.operation) {
		case 'editor_context':
			return {
				project_id: editor.id,
				editor_kind: 'image',
				revision,
				active_page_id: editor.activePageID,
				selected_layer_ids: editor.selectedLayerIDs,
				save_state: editor.saveState,
				page_count: editor.document.pages.length
			};
		case 'editor_commands': {
			const args = request.arguments;
			const entries = commandEntries(typeof args.query === 'string' ? args.query : '');
			const offset = args.offset === undefined ? 0 : Number(args.offset);
			const limit = args.limit === undefined ? 20 : Number(args.limit);
			if (!Number.isSafeInteger(offset) || offset < 0) invalid('offset must be 0 or more');
			if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
				invalid('limit must be from 1 to 100');
			const page = entries
				.slice(offset, offset + limit)
				.map(({ id, description, args: schema }) => ({
					id,
					description,
					args_schema: agentArgumentSchema(schema)
				}));
			return {
				command_count: entries.length,
				offset,
				has_more: offset + limit < entries.length,
				commands: wantsEverything(args.detail)
					? page
					: commandLines(
							page.map(({ id, description, args_schema }) => ({
								id,
								about: description,
								args: args_schema
							}))
						)
			};
		}
		case 'editor_history_inspect': {
			const undo = undoableChange(editor, revision);
			const redo = redoableChange(editor, revision);
			const { done, undone } = agentHistory(editor);
			const latest = redo ?? done.at(-1) ?? undone.at(-1);
			return {
				project_id: editor.id,
				revision,
				can_undo_agent_change: Boolean(undo),
				can_redo_agent_change: Boolean(redo),
				latest_agent_change: latest
					? {
							before_revision: latest.before,
							after_revision: latest.after,
							undone: undone.includes(latest)
						}
					: null
			};
		}
		case 'style_preview':
		case 'preview_render': {
			const args = request.arguments;
			if (args.project_id !== editor.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Preview target or revision changed');
			const pageIDs = requestedPages(editor, args);
			const [pageID] = pageIDs;
			const pageIndex = editor.document.pages.findIndex((entry) => entry.id === pageID);
			const document = JSON.parse(startingJSON) as NonNullable<typeof editor.document>;
			if (pageIDs.length > 1 && request.operation === 'preview_render') {
				const sheet = await renderImagePageSheet(document, pageIDs);
				if (authoredImageJSON(editor) !== startingJSON)
					throw new EditorAgentOperationError(
						'stale_revision',
						'Design changed while rendering the preview'
					);
				return {
					project_id: editor.id,
					page_ids: pageIDs,
					revision,
					provenance: 'contact sheet from the static export renderer',
					...sheet
				};
			}
			if (request.operation === 'style_preview') {
				const definition = args.definition as EditorStyleDefinition;
				const style = definition.typography;
				validateStyleFont(style, documentFonts(document));
				if (!Object.keys(style).length) invalid('This style has no authored typography to preview');
				const targets = new Set((args.target_ids ?? []) as string[]);
				for (const id of targets) {
					const target = document.pages[pageIndex]!.layers.find((layer) => layer.id === id);
					if (!target)
						throw new EditorAgentOperationError(
							'missing_target',
							`Style target ${id} does not exist on this page`
						);
					if (!target.text) invalid(`Style target ${id} is not a text layer`);
				}
				for (const layer of document.pages[pageIndex]!.layers) {
					if (!layer.text || (targets.size && !targets.has(layer.id))) continue;
					layer.text = imageStylePatch(layer.text, style);
				}
			}
			const preview = await renderImagePagePreview(document, document.pages[pageIndex]!);
			if (authoredImageJSON(editor) !== startingJSON)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Design changed while rendering the preview'
				);
			return {
				project_id: editor.id,
				page_id: pageID,
				revision,
				provenance:
					request.operation === 'style_preview'
						? 'proposed style on a copy; live design unchanged'
						: 'static export renderer at preview resolution',
				...preview
			};
		}
		case 'export_start': {
			const args = request.arguments;
			if (args.project_id !== editor.id || args.expected_revision !== revision)
				throw new EditorAgentOperationError('stale_revision', 'Export target or revision changed');
			const format = args.format ?? 'png';
			if (format !== 'png' && format !== 'jpeg' && format !== 'webp' && format !== 'gif')
				invalid('Image export format must be png, jpeg, webp or gif');
			const pageIDs = requestedPages(editor, args);
			const document = JSON.parse(startingJSON) as NonNullable<typeof editor.document>;
			document.export_defaults.format = format;
			const projectID = editor.id;
			const workspaceID = editor.workspaceID;
			return {
				...startEditorExport(projectID, revision, async (signal, progress) => {
					// The server links a file to its page, so pages made a moment ago are stored first.
					if (!(await services.saveNow()))
						throw new EditorAgentOperationError(
							'save_failed',
							'The design could not be saved, so nothing was exported'
						);
					const files: Record<string, unknown>[] = [];
					for (const [position, pageID] of pageIDs.entries()) {
						const pageIndex = document.pages.findIndex((page) => page.id === pageID);
						const rendered = await renderImageEditorPage(
							document,
							document.pages[pageIndex]!,
							pageIndex,
							signal
						);
						progress((position + 0.5) / pageIDs.length, 'uploading');
						const uploaded = await uploadMediaFile({
							workspaceId: workspaceID,
							file: new File([rendered.blob], rendered.filename, { type: rendered.blob.type }),
							source: 'image_editor_export',
							designDocumentId: projectID,
							designPageId: pageID,
							retentionClass: 'library',
							signal
						});
						files.push({
							page_id: pageID,
							media_id: uploaded.id,
							file_name: rendered.filename,
							file_size: rendered.blob.size,
							...pixelSize(document, pageID)
						});
						progress((position + 1) / pageIDs.length, 'rendering');
					}
					const result = { storage: 'workspace_media' };
					return files.length === 1 ? { ...result, ...files[0] } : { ...result, files };
				})
			};
		}
		case 'export_status':
		case 'export_cancel': {
			const args = request.arguments;
			if (args.project_id !== editor.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Export design differs from the connected editor'
				);
			const exportID = stringValue(args.export_id, 'export_id');
			const waitMs =
				typeof args.wait_ms === 'number' && Number.isFinite(args.wait_ms) ? args.wait_ms : 0;
			const job =
				request.operation === 'export_cancel'
					? cancelEditorExport(editor.id, exportID)
					: waitMs > 0
						? await waitForEditorExportStatus(editor.id, exportID, waitMs)
						: editorExportStatus(editor.id, exportID);
			if (!job)
				throw new EditorAgentOperationError(
					'missing_job',
					'Export job is unavailable in this browser session'
				);
			return { ...job };
		}
		case 'editor_history_undo':
		case 'editor_history_redo': {
			const args = request.arguments;
			if (args.project_id !== editor.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Design changed while request was in flight'
				);
			if (args.expected_revision !== revision || authoredImageJSON(editor) !== startingJSON)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Design changed before history operation'
				);
			const undo = request.operation === 'editor_history_undo';
			const change = undo ? undoableChange(editor, revision) : redoableChange(editor, revision);
			if (!change)
				throw new EditorAgentOperationError(
					'history_conflict',
					'A later change prevents this agent history operation'
				);
			const history = agentHistory(editor);
			if (undo) {
				editor.undo();
				history.undone.push(history.done.pop()!);
			} else {
				editor.redo();
				history.done.push(history.undone.pop()!);
			}
			const nextRevision = await editorAuthoredRevision(JSON.parse(authoredImageJSON(editor)));
			return {
				status: undo ? 'undone' : 'redone',
				project_id: editor.id,
				before_revision: revision,
				after_revision: nextRevision,
				persistence_state: editor.saveState
			};
		}
		case 'image_inspect': {
			if (request.arguments.view === 'compact') {
				const named = request.arguments.page_id !== undefined || request.arguments.page_ids;
				const ids = named ? requestedPages(editor, request.arguments) : null;
				const { document } = editor;
				return {
					project_id: editor.id,
					revision,
					title: document.title,
					active_page_id: editor.activePageID,
					pages: compactImagePages(
						document,
						document.pages.filter((page) => !ids || ids.includes(page.id))
					)
				};
			}
			const pageID = request.arguments.page_id ?? editor.activePageID;
			if (typeof pageID !== 'string' || !pageID) invalid('page_id is required');
			const page = editor.document.pages.find((entry) => entry.id === pageID);
			if (!page)
				throw new EditorAgentOperationError('missing_target', `Page ${pageID} does not exist`);
			const layerID = request.arguments.layer_id;
			if (layerID !== undefined && (typeof layerID !== 'string' || !layerID))
				invalid('layer_id must be a stable layer ID');
			const selected = layerID ? page.layers.filter((layer) => layer.id === layerID) : page.layers;
			if (layerID && selected.length === 0)
				throw new EditorAgentOperationError(
					'missing_target',
					`Layer ${layerID} does not exist on page ${pageID}`
				);
			const offset = request.arguments.offset === undefined ? 0 : Number(request.arguments.offset);
			const limit = request.arguments.limit === undefined ? 100 : Number(request.arguments.limit);
			if (
				!Number.isSafeInteger(offset) ||
				offset < 0 ||
				!Number.isSafeInteger(limit) ||
				limit < 1 ||
				limit > 100
			)
				invalid('offset and limit must describe a page of at most 100 layers');
			return {
				project_id: editor.id,
				revision,
				title: editor.document.title,
				page_summaries: editor.document.pages.map((entry) => ({
					id: entry.id,
					name: entry.name,
					layer_count: entry.layers.length
				})),
				pages: [
					{
						id: page.id,
						name: page.name,
						width_px: page.width_px ?? editor.document?.width_px,
						height_px: page.height_px ?? editor.document?.height_px,
						background_color: page.background_color,
						layer_count: selected.length,
						offset,
						has_more: offset + limit < selected.length,
						layers: selected.slice(offset, offset + limit).map((layer) =>
							layerID && JSON.stringify(layer).length <= 128_000
								? layer
								: {
										id: layer.id,
										name: layer.name,
										type: layer.type,
										parent_id: layer.parent_id,
										visible: layer.visible,
										locked: effectivelyLocked(layer.id, page.layers),
										opacity: layer.opacity,
										transform: layer.transform,
										text: layer.text?.text,
										media_id: layer.image?.media_id
									}
						),
						effective_lock: layerID ? effectivelyLocked(layerID, page.layers) : undefined,
						full_layer_truncated: layerID ? JSON.stringify(selected[0]).length > 128_000 : undefined
					}
				]
			};
		}
		case 'style_capture': {
			const texts = editor.document.pages.flatMap((page) =>
				page.layers
					.filter((layer) => layer.text)
					.map((layer) => ({
						font_family: layer.text!.font_family,
						font_asset_id: layer.text!.font_asset_id,
						font_size: layer.text!.font_size,
						color: layer.text!.color,
						align: layer.text!.align
					}))
			);
			return {
				project_id: editor.id,
				revision,
				definition: observedStyle(texts, [], editor.id, revision)
			};
		}
		case 'library_search':
		case 'library_inspect':
		case 'library_apply': {
			const args = request.arguments;
			const templates = await queryImageEditorTemplates(editor.workspaceID);
			const kit = await queryImageEditorBrandKit(editor.workspaceID);
			const preferences = await queryEditorPreferences(editor.workspaceID, editor.id, 'image');
			const records = [
				...(await Promise.all(
					templates.map(async (template) => ({
						id: `template:${template.id}`,
						name: template.name,
						kind: 'template',
						version: await editorAuthoredRevision(template.document),
						slots: template.document.template_slots ?? [],
						document: template.document
					}))
				)),
				...(await Promise.all(
					kit.text_styles.map(async (style) => ({
						id: `text-style:${style.id}`,
						name: style.name,
						kind: 'text-style',
						version: await editorAuthoredRevision(style),
						slots: [],
						style
					}))
				)),
				...(await Promise.all(
					(kit.effect_presets ?? []).map(async (preset) => ({
						id: `effects:${preset.id}`,
						name: preset.name,
						kind: 'effects',
						version: await editorAuthoredRevision(preset),
						slots: [],
						effects: preset.effects
					}))
				))
			];
			if (request.operation !== 'library_apply') {
				const query = String(args.query ?? '')
					.trim()
					.toLocaleLowerCase();
				const entries = records
					.map((record) => ({
						...record,
						favorite: (preferences.favorites ?? []).some(
							(favorite) => favorite.favorite && favorite.entry_id === record.id
						),
						available: true,
						device_local: false
					}))
					.filter((record) =>
						request.operation === 'library_inspect'
							? record.id === args.entry_id
							: (!args.favorites_only || record.favorite) &&
								`${record.name} ${record.kind}`.toLocaleLowerCase().includes(query)
					)
					.toSorted((a, b) => Number(b.favorite) - Number(a.favorite));
				if (request.operation === 'library_inspect' && !entries.length)
					invalid('Library entry is unavailable');
				return {
					revision,
					brand_kit: kit,
					entries: entries.slice(0, 30).map((record) =>
						request.operation === 'library_inspect'
							? record
							: {
									id: record.id,
									name: record.name,
									kind: record.kind,
									version: record.version,
									slots: record.slots,
									favorite: record.favorite,
									available: true,
									device_local: false
								}
					),
					truncated: entries.length > 30
				};
			}
			if (
				args.project_id !== editor.id ||
				args.expected_revision !== revision ||
				authoredImageJSON(editor) !== startingJSON
			)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Design changed while resolving the library'
				);
			const entry = records.find((record) => record.id === args.entry_id);
			if (!entry || entry.version !== args.version)
				invalid('Library entry changed or is unavailable; inspect again');
			const ids = (args.target_ids ?? []) as string[];
			const fills = (args.fills ?? {}) as Record<string, string>;
			if (Object.keys(fills).some((name) => !entry.slots.some((slot) => slot.name === name)))
				invalid('Unknown template slot');
			const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
			if ('document' in entry) {
				if (((args.target_ids ?? []) as string[]).length)
					invalid('Templates create independent pages; do not supply layer target IDs');
				const document = cloneImageEditorDocument(entry.document);
				for (const slot of entry.slots) {
					const text = fills[slot.name];
					if (!text?.trim() || Array.from(segmenter.segment(text)).length > slot.max_characters)
						invalid(
							`Slot ${slot.name} requires readable text within ${slot.max_characters} characters`
						);
					const layer = document.pages
						.flatMap((page) => page.layers)
						.find((layer) => layer.id === slot.target_id);
					if (!layer?.text) invalid('Template slot target is unavailable');
					layer.text.text = text;
					layer.text.runs = undefined;
				}
				const sourceIDs = document.pages.flatMap((page) =>
					page.layers.flatMap((layer) => (layer.image?.media_id ? [layer.image.media_id] : []))
				);
				if (sourceIDs.length) {
					const sources = await queryMediaMetadata(editor.workspaceID, [...new Set(sourceIDs)], {
						force: true
					});
					if (sourceIDs.some((id) => !sources.media.some((source) => source.id === id)))
						invalid('Template media is unavailable in this Workspace');
				}
				if (authoredImageJSON(editor) !== startingJSON)
					throw new EditorAgentOperationError(
						'stale_revision',
						'Design changed while resolving template media'
					);
				const pages = document.pages.map((page) => ({
					...cloneImageEditorPage(page, page.name),
					width_px: page.width_px ?? document.width_px,
					height_px: page.height_px ?? document.height_px
				}));
				if (pages.length + editor.document.pages.length > IMAGE_EDITOR_LIMITS.maxPages)
					invalid('Template exceeds the page limit');
				editor.mutate('Apply template', (draft) => {
					draft.pages.push(...pages);
				});
				editor.clearPixelSelection();
				editor.activePageID = pages[0]!.id;
				editor.selectedLayerIDs = [];
				editor.fitZoom();
			} else {
				if (!ids.length) invalid('Choose exact layers for this style or effect');
				for (const id of ids) requireLayer(editor, id);
				editor.runAtomicEdits('Apply library entry', () => {
					for (const id of ids) {
						const layer = requireLayer(editor, id);
						if ('style' in entry) {
							if (!layer.text) invalid('Text styles require text layers');
							const { id: _id, name: _name, ...style } = entry.style;
							editor.updateLayer(id, {
								text: {
									...layer.text,
									...style,
									font_style: style.font_style === 'italic' ? 'italic' : 'normal'
								}
							});
						} else editor.updateLayer(id, { effects: structuredClone(entry.effects) });
					}
				});
			}
			const nextRevision = await editorAuthoredRevision(JSON.parse(authoredImageJSON(editor)));
			recordAgentChange(editor, revision, nextRevision);
			return {
				status: nextRevision === revision ? 'no_change' : 'committed',
				before_revision: revision,
				after_revision: nextRevision,
				library_id: entry.id,
				library_version: entry.version,
				undo_available: nextRevision !== revision && editor.canUndo
			};
		}
		case 'library_save': {
			const args = request.arguments;
			if (
				args.project_id !== editor.id ||
				args.expected_revision !== revision ||
				authoredImageJSON(editor) !== startingJSON
			)
				throw new EditorAgentOperationError(
					'stale_revision',
					'Design changed before template save'
				);
			const document = cloneImageEditorDocument(editor.document);
			document.template_slots = (args.slots ?? []) as NonNullable<typeof document.template_slots>;
			const template = await createImageEditorTemplate({
				workspace_id: editor.workspaceID,
				name: stringValue(args.name, 'name'),
				category: 'Saved',
				document
			});
			return {
				status: 'saved',
				entry: {
					id: `template:${template.id}`,
					name: template.name,
					kind: 'template',
					version: await editorAuthoredRevision(template.document),
					slots: template.document.template_slots ?? []
				},
				project_unchanged: true
			};
		}
		case 'image_edit': {
			const args = request.arguments;
			if (args.project_id !== editor.id)
				throw new EditorAgentOperationError(
					'wrong_project',
					'Design changed while request was in flight'
				);
			if (args.expected_revision !== revision)
				throw new EditorAgentOperationError(
					'stale_revision',
					`Expected ${args.expected_revision}, current revision is ${revision}`
				);
			if (authoredImageJSON(editor) !== startingJSON)
				throw new EditorAgentOperationError(
					'stale_revision',
					'The design changed while checking the revision'
				);
			if (
				!Array.isArray(args.actions) ||
				args.actions.length < 1 ||
				args.actions.length > MAX_IMAGE_ACTIONS
			)
				invalid(`Image edits accept 1 to ${MAX_IMAGE_ACTIONS} actions per request`);
			const actions = args.actions.map(
				(entry, index) =>
					readImageAction(entry) ?? invalid(`actions[${index}] must be {kind, args}`)
			);
			const dryRun = args.dry_run === true;
			const outcome = await runImageActions({
				editor,
				services,
				actions,
				dryRun,
				requestKey: request.id,
				assertCurrent() {
					if (args.project_id !== editor.id || authoredImageJSON(editor) !== startingJSON)
						throw new EditorAgentOperationError(
							'stale_revision',
							'Design changed while preparing the edit; nothing was applied'
						);
				}
			});
			if (dryRun)
				return {
					status: outcome.status,
					project_id: editor.id,
					before_revision: revision,
					after_revision: revision,
					results: outcome.results,
					problems: outcome.problems
				};
			if (outcome.problems.length) throw problemsError(outcome.problems);
			const { results } = outcome;
			const edited = JSON.parse(authoredImageJSON(editor)) as NonNullable<typeof editor.document>;
			const nextRevision = await editorAuthoredRevision(edited);
			recordAgentChange(editor, revision, nextRevision);
			const before = JSON.parse(startingJSON) as typeof edited;
			return {
				status: nextRevision === revision ? 'no_change' : 'committed',
				project_id: editor.id,
				before_revision: revision,
				after_revision: nextRevision,
				...(await reviewChangedPages(before, edited, args.preview === true)),
				changed_ids: changedIDs(results),
				results,
				preview_state: 'pending',
				persistence_state: nextRevision === revision ? editor.saveState : 'pending'
			};
		}
		default:
			throw new EditorAgentOperationError(
				'unsupported',
				`Unsupported image request ${request.operation}`
			);
	}
}
