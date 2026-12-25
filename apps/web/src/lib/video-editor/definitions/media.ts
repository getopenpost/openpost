/*
 * Bakes project media into a definition: a small picture, or a short run of
 * frames for a video matte. The definition then needs no media file, and the
 * frames cannot decode differently in the export.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import { UserFacingError } from '#lib/errors.ts';
import { resolveMediaBlob } from '../media/import.svelte';
import { mediaPool } from '../media/pool.svelte';
import { ensureProResDecoderForCodec } from '../media/prores-decoder';
import type { DefinitionImage, DefinitionMatte, DefinitionSound } from './types';

const MAX_DATA_LENGTH = 1_300_000;
const IMAGE_EDGE = 1024;
const MATTE_EDGE = 384;
const MATTE_COLUMNS = 8;
const MATTE_FRAMES = 48;

function media(id: string, kind: 'image' | 'video' | 'audio'): MediaMetadata {
	const metadata = mediaPool.get(id);
	const actual = metadata?.tags.includes('audio')
		? 'audio'
		: metadata?.tags.includes('image')
			? 'image'
			: 'video';
	if (!metadata || actual !== kind)
		throw new UserFacingError(m.video_editor_definition_error_media({ id }));
	return metadata;
}

async function dataUrl(blob: Blob): Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let binary = '';
	for (let start = 0; start < bytes.length; start += 8192)
		binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
	return `data:${blob.type};base64,${btoa(binary)}`;
}

async function encode(canvas: OffscreenCanvas): Promise<DefinitionImage> {
	for (const quality of [0.9, 0.7, 0.5]) {
		const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
		if (blob.size * 1.34 > MAX_DATA_LENGTH) continue;
		return {
			data: await dataUrl(blob),
			width: canvas.width,
			height: canvas.height
		};
	}
	throw new UserFacingError(m.video_editor_definition_error_picture());
}

export async function bakeImageBlob(blob: Blob): Promise<DefinitionImage> {
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
		const canvas = new OffscreenCanvas(
			Math.max(1, Math.round(bitmap.width * scale)),
			Math.max(1, Math.round(bitmap.height * scale))
		);
		const context = canvas.getContext('2d')!;
		context.imageSmoothingQuality = 'high';
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return await encode(canvas);
	} finally {
		bitmap.close();
	}
}

export async function bakeImage(mediaId: string): Promise<DefinitionImage> {
	return bakeImageBlob(await resolveMediaBlob(media(mediaId, 'image')));
}

export function mediaIsVideo(mediaId: string): boolean {
	const metadata = mediaPool.get(mediaId);
	return Boolean(metadata && !metadata.tags.includes('image') && !metadata.tags.includes('audio'));
}

export async function bakeMatte(mediaId: string): Promise<DefinitionMatte> {
	const metadata = media(mediaId, 'video');
	return bakeMatteBlob(await resolveMediaBlob(metadata), metadata.fps || 30);
}

/** The whole clip becomes the matte, so it plays over the length of the transition. */
export async function bakeMatteBlob(blob: Blob, fps = 30): Promise<DefinitionMatte> {
	const input = new Input({
		source: new BlobSource(blob),
		formats: ALL_FORMATS
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new UserFacingError(m.video_editor_definition_error_picture());
		await ensureProResDecoderForCodec(track.codec);
		const duration = await track.computeDuration();
		const start = await track.getFirstTimestamp();
		const scale = Math.min(1, MATTE_EDGE / Math.max(track.displayWidth, track.displayHeight));
		const width = Math.max(2, Math.round(track.displayWidth * scale));
		const height = Math.max(2, Math.round(track.displayHeight * scale));
		const wanted = Math.round((duration - start) * fps);
		const frames = Math.min(MATTE_FRAMES, Math.max(1, wanted));
		const columns = Math.min(MATTE_COLUMNS, frames);
		const rows = Math.ceil(frames / columns);
		const canvas = new OffscreenCanvas(width * columns, height * rows);
		const context = canvas.getContext('2d')!;
		const sink = new CanvasSink(track, {
			width,
			height,
			fit: 'fill',
			alpha: await track.canBeTransparent()
		});
		const times = Array.from(
			{ length: frames },
			(_, index) => start + ((duration - start) * index) / frames
		);
		let index = 0;
		for await (const frame of sink.canvasesAtTimestamps(times)) {
			if (frame)
				context.drawImage(
					frame.canvas,
					(index % columns) * width,
					Math.floor(index / columns) * height
				);
			index += 1;
		}
		return { ...(await encode(canvas)), columns, rows, frames };
	} finally {
		input.dispose();
	}
}

export function definitionSound(
	mediaId: string,
	options: { volume?: number; leadSeconds?: number } = {}
): DefinitionSound {
	const metadata = media(mediaId, 'audio');
	return {
		mediaId,
		name: metadata.fileName,
		durationSeconds: Math.min(60, Math.max(0.01, metadata.duration)),
		volume: options.volume ?? 1,
		leadSeconds: options.leadSeconds ?? 0
	};
}
