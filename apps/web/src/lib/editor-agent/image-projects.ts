/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Agent arguments are parsed by the zod schemas below. */
import { z } from 'zod';
import { createImageEditorDesign, instantiateImageEditorTemplate } from '#lib/image-editor/api.ts';
import { findTemplate } from '#lib/image-editor/actions/design-actions.ts';
import { schemaProblems } from '#lib/image-editor/actions/run.ts';
import type { ImageActionServices } from '#lib/image-editor/actions/types.ts';
import {
	imageEditorQueryAPI,
	queryImageEditorConfig,
	queryImageEditorTemplates
} from '#lib/query/image-editor.ts';
import {
	AFTER_RESPONSE,
	EditorAgentOperationError,
	type EditorAgentRequest
} from './browser-relay';

const listArgs = z.object({
	query: z.string().max(200).default(''),
	offset: z.number().int().min(0).default(0),
	limit: z.number().int().min(1).max(100).default(50)
});
const createArgs = z.object({
	name: z.string().trim().min(1).max(160),
	format: z.string().min(1).optional(),
	template: z.string().min(1).optional(),
	width: z.number().int().min(64).max(4096).optional(),
	height: z.number().int().min(64).max(4096).optional(),
	open: z.boolean().default(true)
});
const openArgs = z.object({ project_id: z.string().min(1) });

function parse<Schema extends z.ZodType>(
	schema: Schema,
	args: Record<string, unknown>
): z.output<Schema> {
	const parsed = schema.safeParse(args);
	if (parsed.success) return parsed.data;
	throw new EditorAgentOperationError(
		'invalid_operation',
		schemaProblems(parsed.error.issues).join('; ')
	);
}

/** Lists, creates and opens designs. Null when the request is about something else. */
export async function handleImageProjectRequest(
	request: EditorAgentRequest,
	{ workspaceID, openID }: { workspaceID: string; openID: string },
	services: ImageActionServices
): Promise<Record<string, unknown> | null> {
	const { openDesign } = services;
	const opening = async (id: string): Promise<Record<string, unknown>> => {
		if (!openDesign)
			throw new EditorAgentOperationError('unsupported', 'This editor cannot open designs');
		if (!(await services.saveNow()))
			throw new EditorAgentOperationError(
				'save_failed',
				'The open design could not be saved, so it stays open'
			);
		return {
			status: 'opening',
			project_id: id,
			next: 'Poll editor_context with the same session_id until project_id matches; requests sent meanwhile wait in the queue.',
			[AFTER_RESPONSE]: () => openDesign(id)
		};
	};
	switch (request.operation) {
		case 'project_list': {
			const { query, offset, limit } = parse(listArgs, request.arguments);
			const { designs, total } = await imageEditorQueryAPI.listDesigns(
				workspaceID,
				{
					search: query.trim(),
					trashed: false,
					limit,
					offset
				},
				new AbortController().signal
			);
			return {
				project_count: total,
				offset,
				has_more: offset + designs.length < total,
				projects: designs.map((design) => ({
					id: design.id,
					name: design.title,
					size: `${design.width_px}x${design.height_px}`,
					page_count: design.page_count,
					updated_at: design.updated_at
				})),
				open_project_id: openID
			};
		}
		case 'project_create': {
			const args = parse(createArgs, request.arguments);
			const { name, format, template, width, height, open } = args;
			if ([format, template, width ?? height].filter((value) => value !== undefined).length > 1)
				throw new EditorAgentOperationError(
					'invalid_operation',
					'Use one of format, template, or width with height'
				);
			if ((width === undefined) !== (height === undefined))
				throw new EditorAgentOperationError(
					'invalid_operation',
					'width and height are used together'
				);
			let design;
			if (template) {
				const found = findTemplate(await queryImageEditorTemplates(workspaceID), template);
				design = await instantiateImageEditorTemplate(found.id, workspaceID, name);
			} else {
				const presets = (await queryImageEditorConfig()).presets ?? [];
				const key = format ?? (width ? undefined : 'instagram-square');
				const preset = presets.find((entry) => entry.key === key);
				if (key && !preset)
					throw new EditorAgentOperationError(
						'missing_target',
						`Format "${key}" does not exist; formats: ${presets.map((entry) => entry.key).join(', ')}`
					);
				design = await createImageEditorDesign(workspaceID, {
					title: name,
					preset_key: preset?.key ?? 'custom',
					width_px: preset?.width_px ?? width,
					height_px: preset?.height_px ?? height,
					client_request_id: request.id
				});
			}
			const created = {
				project_id: design.id,
				width_px: design.document.width_px,
				height_px: design.document.height_px,
				page_count: design.document.pages.length
			};
			return open
				? { ...created, ...(await opening(design.id)) }
				: { status: 'created', ...created };
		}
		case 'project_open': {
			const { project_id } = parse(openArgs, request.arguments);
			if (project_id === openID) return { status: 'open', project_id };
			// An unknown id must fail here, not after the tab has left this design.
			const design = await imageEditorQueryAPI
				.getDesign(workspaceID, project_id, new AbortController().signal)
				.catch(() => null);
			if (!design)
				throw new EditorAgentOperationError(
					'missing_target',
					`Design ${project_id} does not exist in this Workspace; project_list has the ids`
				);
			return opening(project_id);
		}
		default:
			return null;
	}
}
