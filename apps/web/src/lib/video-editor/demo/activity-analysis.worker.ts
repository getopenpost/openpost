import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { ensureProResDecoderForCodec } from '../media/prores-decoder.ts';
import { activityDetector, type Suggestion } from './activity-detector.ts';
export interface Request {
	blob: Blob;
	start: number;
	end: number;
	stream?: number;
}
export type Response = { progress: number } | { results: Suggestion[] } | { failed: true };
self.onmessage = async ({ data }: MessageEvent<Request>) => {
	const input = new Input({ source: new BlobSource(data.blob), formats: ALL_FORMATS });
	try {
		const track =
			data.stream === undefined
				? await input.getPrimaryVideoTrack()
				: (await input.getVideoTracks())[data.stream];
		if (!track) throw new Error('Video track');
		await ensureProResDecoderForCodec(track.codec);
		const [w, h, rotation] = await Promise.all([
			track.getSquarePixelWidth(),
			track.getSquarePixelHeight(),
			track.getRotation()
		]);
		const rotated = Math.abs(rotation / 90) % 2 === 1;
		const scale = Math.min(1, 384 / Math.max(w, h));
		const sink = new CanvasSink(track, {
			width: Math.max(1, Math.round((rotated ? h : w) * scale)),
			height: Math.max(1, Math.round((rotated ? w : h) * scale)),
			fit: 'fill',
			poolSize: 1
		});
		const detector = activityDetector(),
			count = Math.ceil((data.end - data.start) * 6);
		function* times() {
			for (let i = 0; i < count; i++) yield data.start + i / 6;
		}
		let index = 0,
			previous = -Infinity;
		for await (const frame of sink.canvasesAtTimestamps(times())) {
			if (++index % 3 === 0) self.postMessage({ progress: index / count } satisfies Response);
			if (!frame || frame.timestamp <= previous) continue;
			previous = frame.timestamp;
			const { width, height } = frame.canvas,
				ctx = frame.canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) throw new Error('Frame');
			detector.push({
				width,
				height,
				time: Math.max(data.start, frame.timestamp),
				data: ctx.getImageData(0, 0, width, height).data
			});
		}
		if (!Number.isFinite(previous)) throw new Error('Decode');
		self.postMessage({ results: detector.finish(data.end) } satisfies Response);
	} catch {
		self.postMessage({ failed: true } satisfies Response);
	} finally {
		input.dispose();
	}
};
