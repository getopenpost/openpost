/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Action results are open JSON records for the MCP reply; arguments are parsed by each action's schema. */
import { z } from 'zod';
import type { ImageEditorController } from '../editor.svelte';
import type { ImageEditorBackgroundRemoval } from '../background-removal';
import type {
	ImageEditorLayer,
	ImageEditorPage,
	ImageEditorPreset,
	ImageEditorTemplate,
	ImageEditorTextValue
} from '../types';

/** A problem an agent can act on. `code` is stable; the message names the way out. */
export class ImageActionError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
	}
}

export function invalidAction(message: string): never {
	throw new ImageActionError('invalid_operation', message);
}

export interface ImageActionMedia {
	id: string;
	name: string;
	width: number;
	height: number;
	animated: boolean;
}

interface MeasuredText {
	/** Wider than the requested box when one word does not fit. */
	width: number;
	height: number;
	/** The widest line, without the empty rest of the box. */
	ink: number;
	lines: number;
	/** The rows from the top of the highest letter to the bottom of the lowest one. */
	letters: () => { top: number; bottom: number };
}

export type TextMeasurer = (text: ImageEditorTextValue, width: number) => MeasuredText;

/** Everything a list of actions needs from the network, loaded before the first one runs. */
export interface ImageActionResources {
	media: Map<string, ImageActionMedia | ImageActionError>;
	formats: ImageEditorPreset[];
	templates: ImageEditorTemplate[];
}

/** What the open editor lends to commands that reach past the document. */
export interface ImageActionServices {
	saveNow: () => Promise<boolean>;
	openDesign?: (id: string) => void;
	backgroundRemoval: ImageEditorBackgroundRemoval;
	backgroundModelBaseURL: string;
	actorID: () => string;
	guestMode: boolean;
}

export interface ImageActionContext {
	editor: ImageEditorController;
	resources: ImageActionResources;
	services: ImageActionServices | null;
	measure: TextMeasurer;
	/** Identifies the request, so a repeated delivery does not pay for generation twice. */
	requestKey: string;
	/**
	 * Slow work such as background removal. The first pass over the list returns
	 * undefined here and only checks the edits; the work then runs, and the pass
	 * that is kept receives its result.
	 */
	slow: <T>(work: () => Promise<T>) => T | undefined;
	/** Runs once the edits are committed, for example to save a version. */
	after: (work: () => Promise<Record<string, unknown>>) => void;
	/** The page the person should see when the edits are done. */
	show: (pageID: string) => void;
}

export type ImageActionResult = Record<string, unknown>;

export interface ImageAction<Schema extends z.ZodType = z.ZodType> {
	id: string;
	/** Read by an agent that has seen nothing else. */
	description: string;
	/** Extra search words people use that do not appear in the id or description. */
	keywords?: readonly string[];
	args: Schema;
	/** Loads resources that the argument walker cannot recognise by key. */
	load?: (
		loader: ImageActionLoader,
		args: Record<string, unknown>,
		editor: ImageEditorController
	) => Promise<void>;
	run: (context: ImageActionContext, args: z.output<Schema>) => ImageActionResult;
}

export interface ImageActionLoader {
	media: (references: string[]) => Promise<void>;
	templates: () => Promise<ImageEditorTemplate[]>;
}

/** Erases the argument type so commands with different arguments share one list. */
export function imageAction<Schema extends z.ZodType>(action: ImageAction<Schema>): ImageAction {
	return { ...action, run: (context, args) => action.run(context, action.args.parse(args)) };
}

export const ANCHORS = [
	'top-left',
	'top',
	'top-right',
	'left',
	'center',
	'right',
	'bottom-left',
	'bottom',
	'bottom-right'
] as const;
export type Anchor = (typeof ANCHORS)[number];

export const colorArg = z
	.string()
	.min(1)
	.max(80)
	.describe(
		'Hex colour such as "#1d4ed8" (or "#1d4ed880" with opacity), "white", "black", "transparent", or the name of a brand kit colour.'
	);
export const lengthArg = z
	.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?%$/, 'use pixels or a percentage')])
	.describe('Pixels, or a percentage of the page such as "50%".');
export const layerIDArg = z
	.string()
	.min(1)
	.describe('Layer id, or its name when only one matches.');
export const layerIDsArg = z.array(layerIDArg).min(1).max(100);
export const pageIDArg = z.string().min(1).describe('Page id. Default: the page on screen.');
export const pageIDsArg = z.array(z.string().min(1)).min(1).max(35);
export const mediaArg = z
	.string()
	.min(1)
	.max(300)
	.describe('Media id, or the file name of a picture in the Workspace media library.');
export const formatArg = z
	.string()
	.min(1)
	.describe(
		'Network format key: instagram-square 1080x1080, instagram-portrait 1080x1350, story-reel-slide 1080x1920, linkedin-square 1200x1200, linkedin-landscape 1200x627, x-landscape 1600x900, youtube-thumbnail 1280x720.'
	);
export const focusArg = z
	.union([
		z.enum(ANCHORS),
		z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
	])
	.describe('The part of the picture to keep in view: an anchor, or x and y from 0 to 1.');

export const placementArgs = {
	at: z
		.enum(ANCHORS)
		.optional()
		.describe('Place inside the page margins, for example "bottom-left".'),
	margin: lengthArg
		.optional()
		.describe('Distance to the page edges, in pixels or percent of the shorter side. Default 8%.'),
	x: lengthArg.optional().describe('Left edge, from the left of the page.'),
	y: lengthArg.optional().describe('Top edge, from the top of the page.'),
	width: lengthArg.optional(),
	height: lengthArg.optional(),
	grid: z
		.strictObject({
			columns: z.number().int().min(1).max(12),
			rows: z.number().int().min(1).max(12).default(1),
			column: z.number().int().min(1).max(12).default(1),
			row: z.number().int().min(1).max(12).default(1),
			column_span: z.number().int().min(1).max(12).default(1),
			row_span: z.number().int().min(1).max(12).default(1),
			gap: lengthArg.optional()
		})
		.optional()
		.describe('Cell of a grid inside the margins. Columns and rows count from 1.'),
	below: layerIDArg.optional().describe('Put the top edge under this layer.'),
	above: layerIDArg.optional().describe('Put the bottom edge over this layer.'),
	right_of: layerIDArg.optional(),
	left_of: layerIDArg.optional(),
	gap: lengthArg.optional().describe('Distance to that layer. Default 3% of the shorter side.'),
	fill_page: z.boolean().optional().describe('Cover the whole page, ignoring margins.'),
	rotation: z.number().min(-360).max(360).optional().describe('Degrees, clockwise.')
} as const;

export interface ActionLayer {
	page: ImageEditorPage;
	layer: ImageEditorLayer;
}
