/* Keeps a logo or a camera recording in a corner. The clip menu and agents run the same command. */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import {
	canPinPicture,
	PICTURE_CORNERS,
	pinPictures,
	type PictureCorner
} from '../timeline/actions/pin-picture';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandFailure, defineEditorCommand } from './types';

export function cornerLabel(corner: PictureCorner): string {
	switch (corner) {
		case 'top-left':
			return m.video_editor_corner_pin_top_left();
		case 'top-right':
			return m.video_editor_corner_pin_top_right();
		case 'bottom-left':
			return m.video_editor_corner_pin_bottom_left();
		case 'bottom-right':
			return m.video_editor_corner_pin_bottom_right();
	}
}

const pinPictureCommand = defineEditorCommand({
	id: 'item.pinToCorner',
	label: m.video_editor_pin_picture,
	scope: 'timeline',
	description:
		'Keep images (itemIds), such as a logo, small in a corner on a free track above, for the whole video (wholeVideo false keeps their times). Videos over another clip, such as a camera, keep their time and track. size is a share of the short side. One undo step; other clips stay.',
	keywords: [
		'logo',
		'watermark',
		'corner',
		'brand',
		'bug',
		'overlay',
		'picture in picture',
		'pip',
		'camera',
		'webcam'
	],
	args: z.strictObject({
		itemIds: z.array(z.string().min(1)).min(1).max(50),
		corner: z.enum(PICTURE_CORNERS),
		size: z
			.number()
			.min(0.02)
			.max(1)
			.optional()
			.describe('Longest side, 0.02 to 1; default 0.16, or 0.4 for a video'),
		wholeVideo: z.boolean().optional().describe('Show an image from start to end; default true')
	}),
	enabled: (_ctx, args) =>
		args.itemIds.some((id) => canPinPicture(timelineStore.itemById.get(id))) ||
		m.video_editor_pin_picture_images_only(),
	run: (_ctx, args) => {
		const itemIds = pinPictures(args);
		return itemIds.length > 0
			? { ok: true as const, changed: true, itemIds }
			: commandFailure('no-images', m.video_editor_pin_picture_images_only());
	}
});

export const pinPictureCommands = [pinPictureCommand];
