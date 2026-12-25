import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { ensureProResDecoderForCodec } from '../media/prores-decoder.ts';
import { activityDetector, type Suggestion } from './activity-detector.ts';
import { screenActivityDetector, type ScreenAnalysisResult } from './screen-activity.ts';

export interface Request {
	blob: Blob;
	start: number;
	end: number;
	stream?: number;
	/** 'review' preserves the fast 384 px / 6 fps Review activity scan; 'screen' runs 480 px / 10 fps pointer/click/typing analysis. */
	mode?: 'review' | 'screen';
	fps?: number;
}
export type Response =
	| { progress: number }
	| { results: Suggestion[]; screen?: ScreenAnalysisResult }
	| { failed: true };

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
		const isScreenMode = data.mode === 'screen';
		const maxEdge = isScreenMode ? 480 : 384;
		const sampleFps = isScreenMode ? Math.max(4, Math.min(15, data.fps ?? 10)) : 6;
		const scale = Math.min(1, maxEdge / Math.max(w, h));
		const sink = new CanvasSink(track, {
			width: Math.max(1, Math.round((rotated ? h : w) * scale)),
			height: Math.max(1, Math.round((rotated ? w : h) * scale)),
			fit: 'fill',
			poolSize: 1
		});
		const count = Math.max(1, Math.ceil((data.end - data.start) * sampleFps));
		function* times() {
			for (let i = 0; i < count; i++) yield data.start + i / sampleFps;
		}
		const screenDetector = isScreenMode ? screenActivityDetector(sampleFps) : null;
		const reviewDetector = isScreenMode ? null : activityDetector();
		let index = 0;
		let previous = -Infinity;
		for await (const frame of sink.canvasesAtTimestamps(times())) {
			if (++index % 3 === 0)
				self.postMessage({ progress: Math.min(0.99, index / count) } satisfies Response);
			if (!frame || frame.timestamp <= previous) continue;
			previous = frame.timestamp;
			const { width, height } = frame.canvas;
			const ctx = frame.canvas.getContext('2d', { willReadFrequently: true });
			if (!ctx) throw new Error('Frame');
			const sample = {
				width,
				height,
				time: Math.max(data.start, frame.timestamp),
				data: ctx.getImageData(0, 0, width, height).data
			};
			if (screenDetector) screenDetector.push(sample);
			else reviewDetector!.push(sample);
		}
		if (!Number.isFinite(previous)) throw new Error('Decode');
		if (screenDetector) {
			const screen = screenDetector.finish(data.end);
			self.postMessage({ results: screen.suggestions, screen } satisfies Response);
		} else {
			self.postMessage({ results: reviewDetector!.finish(data.end) } satisfies Response);
		}
	} catch {
		self.postMessage({ failed: true } satisfies Response);
	} finally {
		input.dispose();
	}
};
