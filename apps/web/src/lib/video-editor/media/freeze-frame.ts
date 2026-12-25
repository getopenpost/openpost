import { ensureProResDecoderForCodec } from './prores-decoder';
import type { TimelineItem } from '../project/types';
import { frameToSourceSeconds } from './render-plan';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveMediaBlob } from './import.svelte';
import { applyHideAreasToCanvas, resolveHideAreasAtTime } from '../motion/hide-render';

export interface ExtractedFreezeFrame {
	blob: Blob;
	width: number;
	height: number;
	sourceSeconds: number;
}

async function canvasToPng(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
	if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/png' });
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error('The decoded frame could not be saved.'))),
			'image/png'
		);
	});
}

interface DisposableCanvasSink {
	dispose?: () => void;
}

/** Decode the exact source frame shown by a clip, at the source's display resolution. */
async function extractFreezeFrameFromBlob(
	blob: Blob,
	item: TimelineItem,
	playheadFrame: number,
	timelineFps: number
): Promise<ExtractedFreezeFrame> {
	if (item.type !== 'video') throw new Error('Freeze frames require a video clip.');
	if (playheadFrame <= item.from || playheadFrame >= item.from + item.durationInFrames) {
		throw new Error('Place the playhead inside the selected video clip.');
	}

	const sourceSeconds = frameToSourceSeconds(item, playheadFrame, timelineFps);
	const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
	const input = new Input({
		source: new BlobSource(blob),
		formats: ALL_FORMATS
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error('The selected media has no video track.');
		await ensureProResDecoderForCodec(track.codec);
		const width = Math.max(1, Math.round(track.displayWidth));
		const height = Math.max(1, Math.round(track.displayHeight));
		const sink = new CanvasSink(track, {
			width,
			height,
			fit: 'fill',
			alpha: await track.canBeTransparent()
		});
		try {
			const wrapped = await sink.getCanvas(sourceSeconds);
			if (!wrapped) throw new Error('The source frame could not be decoded.');
			const activeHide = resolveHideAreasAtTime(item.hideAreas, sourceSeconds);
			let outputCanvas: OffscreenCanvas | HTMLCanvasElement = wrapped.canvas;
			if (activeHide.length > 0) {
				const copy =
					'OffscreenCanvas' in globalThis
						? new OffscreenCanvas(width, height)
						: Object.assign(document.createElement('canvas'), { width, height });
				const ctx = copy.getContext('2d', { willReadFrequently: true });
				if (!ctx) {
					throw new Error(
						'Could not apply hidden areas to freeze frame: 2D canvas context is unavailable.'
					);
				}
				ctx.drawImage(wrapped.canvas, 0, 0, width, height);
				applyHideAreasToCanvas(ctx, width, height, activeHide);
				outputCanvas = copy;
			}
			return {
				blob: await canvasToPng(outputCanvas),
				width,
				height,
				sourceSeconds
			};
		} finally {
			// SAFETY: Mediabunny CanvasSink may expose an optional dispose method at runtime.
			(sink as DisposableCanvasSink).dispose?.();
		}
	} finally {
		input.dispose?.();
	}
}

export async function extractFreezeFrame(
	media: MediaMetadata,
	item: TimelineItem,
	playheadFrame: number,
	timelineFps: number
): Promise<ExtractedFreezeFrame> {
	return extractFreezeFrameFromBlob(
		await resolveMediaBlob(media),
		item,
		playheadFrame,
		timelineFps
	);
}
