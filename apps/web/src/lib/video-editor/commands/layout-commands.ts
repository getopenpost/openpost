/**
 * Registered commands for split-screen layouts (`layout.apply`) and batch photo
 * slideshows (`photos.slideshow`). Shared by the UI dialogs and AI agents.
 */
import { z } from 'zod';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { BENTO_LAYOUT_PRESETS, type BentoLayoutPreset } from '../timeline/bento-layout';
import { applyLayoutAction, isVisualMedia } from '../timeline/actions/bento-layout';
import { addPhotoSlideshowAction } from '../timeline/actions/photo-slideshow';
import { SLIDESHOW_MOVEMENTS, SLIDESHOW_ORDERS } from '../timeline/photo-slideshow';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { transitionCatalog } from '../transitions/catalog';
import { commandFailure, defineEditorCommand, type EditorCommandResult } from './types';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour');
const mediaRef = z
	.string()
	.min(1)
	.describe('A media_id, or the file name or folder path of imported media');

const cellOptionSchema = z.strictObject({
	fit: z.enum(['fill', 'fit']).optional().describe('Cell sizing mode; default fill'),
	focus: z
		.strictObject({
			x: z.number().min(0).max(1),
			y: z.number().min(0).max(1)
		})
		.optional()
		.describe('Normalized focus point (0..1) inside the cell when filling')
});

const layoutApplyArgs = z
	.strictObject({
		itemIds: z
			.array(z.string().min(1))
			.min(1)
			.max(16)
			.optional()
			.describe('Existing timeline visual item IDs to lay out'),
		media: z
			.array(mediaRef)
			.min(1)
			.max(16)
			.optional()
			.describe('Imported visual media IDs, file names, or paths to place at playhead and lay out'),
		layout: z
			.enum(BENTO_LAYOUT_PRESETS)
			.optional()
			.describe(
				'Layout name: side-by-side, stacked, three-row, one-big-two-small, grid-4, pip-tl, pip-tr, pip-bl, pip-br, vertical-beside-wide, two-vertical, three-vertical, side-fill-blur, side-fill-color, side-fill-clip'
			),
		cols: z.number().int().min(1).max(8).optional(),
		rows: z.number().int().min(1).max(8).optional(),
		gap: z.number().min(0).max(500).default(0),
		padding: z.number().min(0).max(500).default(0),
		cornerRadius: z.number().min(0).max(500).optional(),
		fit: z.enum(['fill', 'fit']).default('fill'),
		cells: z.array(cellOptionSchema).max(16).optional(),
		orderedChains: z
			.array(z.array(z.string().min(1)).min(1))
			.max(16)
			.optional(),
		seconds: z
			.number()
			.positive()
			.max(43_200)
			.optional()
			.describe('Clip duration in seconds when placing media; omit for the shortest clip'),
		startFrame: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe('Start frame when placing media; omit for the current playhead frame'),
		soundFrom: z
			.union([z.number().int().min(0), z.literal('none'), z.literal('keep'), z.string().min(1)])
			.optional()
			.describe(
				'Which clip keeps sound: 0-based index, item or media id, "none" to mute all, or "keep" for existing clips'
			),
		backgroundColor: hexColor
			.optional()
			.describe('Hex colour for side-fill-color (default #111111)'),
		sideMedia: mediaRef
			.optional()
			.describe('Second visual media file for side-fill-clip with one primary clip')
	})
	.refine((value) => Boolean(value.itemIds?.length) !== Boolean(value.media?.length), {
		message: 'pass either itemIds or media, not both'
	});

const slideshowTransitionSchema = z.union([
	z.literal('none'),
	z.string().min(1),
	z.strictObject({
		type: z.string().min(1),
		seconds: z.number().min(0.1).max(5).optional()
	})
]);

const photosSlideshowArgs = z.strictObject({
	media: z
		.array(mediaRef)
		.min(1)
		.max(200)
		.describe('Photo media IDs, file names, or folder paths (up to 200 photos in one call)'),
	seconds: z
		.number()
		.positive()
		.max(300)
		.default(4)
		.describe('Seconds per slide (ignored when fitToMusic is true and music is present)'),
	order: z.enum(SLIDESHOW_ORDERS).default('listed'),
	movement: z
		.enum(SLIDESHOW_MOVEMENTS)
		.default('gentle')
		.describe('Gentle movement using editable crop keyframes with smooth easing'),
	transition: slideshowTransitionSchema.default('fade'),
	transitionSeconds: z.number().min(0.1).max(5).optional(),
	pairPortraits: z
		.boolean()
		.default(true)
		.describe(
			'Pair consecutive portrait photos side by side on wide canvases; lone portraits get a blurred backdrop'
		),
	gap: z.number().min(0).max(200).default(0),
	cornerRadius: z.number().min(0).max(200).default(0),
	fitToMusic: z
		.boolean()
		.default(false)
		.describe(
			'Match total slideshow length to existing timeline music or the supplied music track; fittedToMusic in the result is false when there was none'
		),
	music: mediaRef.optional().describe('Optional audio media file to place under the slideshow'),
	startFrame: z
		.number()
		.int()
		.min(0)
		.optional()
		.describe('Start frame on the timeline; omit for current playhead frame')
});

function lookupProjectMedia(reference: string): MediaMetadata[] {
	const direct = mediaPool.get(reference);
	if (direct) return [direct];
	const wanted = reference.normalize('NFC');
	const all = mediaPool.order.flatMap((id) => mediaPool.get(id) ?? []);
	const atPath = all.filter((media) => media.sourcePath?.normalize('NFC') === wanted);
	return atPath.length ? atPath : all.filter((media) => media.fileName.normalize('NFC') === wanted);
}

function resolveMediaRef(
	reference: string
): { ok: true; media: MediaMetadata } | { ok: false; message: string } {
	const found = lookupProjectMedia(reference);
	if (found.length === 1 && found[0]) return { ok: true, media: found[0] };
	if (found.length > 1) {
		return {
			ok: false,
			message: `several files are named "${reference}"; pass the media_id or folder path`
		};
	}
	return { ok: false, message: `"${reference}" is not in the project media library` };
}

function defaultPresetForCount(count: number): BentoLayoutPreset {
	if (count <= 1) return 'side-fill-blur';
	if (count === 2) return 'side-by-side';
	if (count === 3) return 'three-row';
	return 'grid-4';
}

export const commandReceiptItemsSchema = z.object({
	items: z.array(
		z.object({
			id: z.string(),
			mediaId: z.string().optional(),
			start: z.number(),
			duration: z.number(),
			role: z.string().optional()
		})
	)
});

export function parseCommandReceiptIds(result: EditorCommandResult): string[] {
	const parsed = commandReceiptItemsSchema.safeParse(result);
	return parsed.success ? parsed.data.items.map((item) => item.id) : [];
}

export type LayoutApplyCommandArgs = z.input<typeof layoutApplyArgs>;
export type PhotosSlideshowCommandArgs = z.input<typeof photosSlideshowArgs>;

const layoutApplyCommand = defineEditorCommand({
	id: 'layout.apply',
	label: m.video_editor_bento_apply,
	scope: 'timeline',
	description:
		'Arrange existing timeline clips or place media files at the playhead into a split screen, grid, corner picture-in-picture, vertical-beside-wide, or single-clip side fill in one undoable edit. Cells fill cleanly by default using existing crop (refit) and transform fields with optional per-cell fill/fit and focus point (0..1), gap, padding, and cornerRadius. When placing media, all clips share one length (shortest clip or seconds) and one clip keeps sound while others are muted. Returns the placed or updated item ids with start and duration.',
	args: layoutApplyArgs,
	run: (_ctx, args) => {
		let resolvedMedia: MediaMetadata[] | undefined;
		if (args.media) {
			resolvedMedia = [];
			for (const ref of args.media) {
				const found = resolveMediaRef(ref);
				if (!found.ok) return commandFailure('invalid_target', found.message);
				if (!isVisualMedia(found.media)) {
					return commandFailure('invalid_target', `"${ref}" is not a visual media file`);
				}
				resolvedMedia.push(found.media);
			}
		}

		let sideMedia: MediaMetadata | undefined;
		if (args.sideMedia) {
			const found = resolveMediaRef(args.sideMedia);
			if (!found.ok) return commandFailure('invalid_target', found.message);
			if (!isVisualMedia(found.media)) {
				return commandFailure('invalid_target', `"${args.sideMedia}" is not a visual media file`);
			}
			sideMedia = found.media;
		}

		let soundFrom = args.soundFrom;
		if (soundFrom !== undefined && soundFrom !== 'none' && soundFrom !== 'keep') {
			const isIndex = Number.isInteger(soundFrom);
			const named = isIndex ? undefined : resolveMediaRef(String(soundFrom));
			if (named?.ok) soundFrom = named.media.id;
			const entries: Array<readonly (string | undefined)[]> =
				resolvedMedia?.map((media) => [media.id]) ??
				(args.itemIds ?? []).map((id) => [id, timelineStore.itemById.get(id)?.mediaId]);
			const known = isIndex
				? Number(soundFrom) < entries.length
				: entries.some((ids) => ids.includes(String(soundFrom)));
			if (!known) {
				return commandFailure(
					'invalid_arguments',
					`soundFrom ${JSON.stringify(args.soundFrom)} is not one of these clips; pass an index from 0 to ${entries.length - 1}, a clip id, "none" or "keep"`
				);
			}
		}

		const count = (resolvedMedia?.length ?? args.itemIds?.length ?? 0) + (sideMedia ? 1 : 0);
		const preset = args.layout ?? defaultPresetForCount(count);
		const result = applyLayoutAction({
			itemIds: args.itemIds,
			media: resolvedMedia,
			canvasWidth: sequenceStore.activeWidth,
			canvasHeight: sequenceStore.activeHeight,
			config: {
				preset,
				cols: args.cols,
				rows: args.rows,
				gap: args.gap,
				padding: args.padding,
				cornerRadius: args.cornerRadius,
				fit: args.fit,
				cells: args.cells
			},
			orderedChains: args.orderedChains,
			seconds: args.seconds,
			startFrame: args.startFrame,
			soundFrom,
			backgroundColor: args.backgroundColor,
			sideMedia
		});

		if (!result) return commandFailure('invalid_target', m.video_editor_layout_apply_failed());
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			...result
		};
	}
});

const photosSlideshowCommand = defineEditorCommand({
	id: 'photos.slideshow',
	label: m.video_editor_slideshow_add,
	scope: 'timeline',
	description:
		'Place a batch of up to 200 photos (including 60+ photos in one call, one undo) as a finished slideshow. Orders photos as listed, by EXIF date taken, or by name; applies varied gentle movement (slow zoom in/out or pan using editable crop keyframes with smooth easing so neighbours differ and faces stay in frame); adds transitions; pairs consecutive portrait photos side by side on wide canvases (or puts a blurred copy behind lone portraits); and can fit total duration to end with existing timeline music or a supplied music file. Returns all created item ids with start and duration.',
	args: photosSlideshowArgs,
	run: (_ctx, args) => {
		const photos: MediaMetadata[] = [];
		for (const ref of args.media) {
			const found = resolveMediaRef(ref);
			if (!found.ok) return commandFailure('invalid_target', found.message);
			if (!found.media.tags.includes('image') && !found.media.mimeType.startsWith('image/')) {
				return commandFailure('invalid_target', `"${ref}" is not an image file`);
			}
			photos.push(found.media);
		}

		let music: MediaMetadata | undefined;
		if (args.music) {
			const found = resolveMediaRef(args.music);
			if (!found.ok) return commandFailure('invalid_target', found.message);
			if (!found.media.hasAudio && !found.media.tags.includes('audio')) {
				return commandFailure('invalid_target', `"${args.music}" has no audio`);
			}
			music = found.media;
		}

		const transitionName =
			args.transition instanceof Object ? args.transition.type : args.transition;
		const transitionSeconds =
			args.transition instanceof Object
				? (args.transition.seconds ?? args.transitionSeconds)
				: args.transitionSeconds;
		if (transitionName !== 'none') {
			const known = new Set(transitionCatalog().all.map((entry) => entry.id));
			if (!known.has(transitionName)) {
				const common = transitionCatalog()
					.curated.map((entry) => entry.id)
					.join(', ');
				return commandFailure(
					'invalid_arguments',
					`unknown transition "${transitionName}"; use none or one of ${common}`
				);
			}
		}

		const result = addPhotoSlideshowAction({
			media: photos,
			seconds: args.seconds,
			order: args.order,
			movement: args.movement,
			transition: transitionName,
			transitionSeconds,
			pairPortraits: args.pairPortraits,
			gap: args.gap,
			cornerRadius: args.cornerRadius,
			fitToMusic: args.fitToMusic,
			music,
			startFrame: args.startFrame
		});

		if (!result) return commandFailure('invalid_target', m.video_editor_slideshow_no_photos());
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			...result
		};
	}
});

export const layoutCommands = [layoutApplyCommand, photosSlideshowCommand];
