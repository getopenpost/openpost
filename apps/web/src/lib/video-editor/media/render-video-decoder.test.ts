import { describe, expect, it, vi } from 'vitest';
import type { VideoSample, VideoSampleSink } from 'mediabunny';
import { ResilientVideoFrameDecoder } from './render-video-decoder';

function makeStubFrame(w: number, h: number, timestamp: number): VideoFrame {
	const stub: Partial<VideoFrame> = {
		displayWidth: w,
		displayHeight: h,
		codedWidth: w,
		codedHeight: h,
		timestamp: Math.round(timestamp * 1_000_000),
		close: vi.fn()
	};
	// SAFETY: test stub supplies every VideoFrame member ResilientVideoFrameDecoder reads.
	return stub as VideoFrame;
}

function makeFakeVideoSample(options: {
	displayWidth: number;
	displayHeight: number;
	timestamp: number;
	rotation?: 0 | 90 | 180 | 270;
}) {
	const { displayWidth, displayHeight, timestamp, rotation = 0 } = options;
	const toVideoFrameSpy = vi.fn(() => makeStubFrame(displayWidth, displayHeight, timestamp));
	const transformSpy = vi.fn<VideoSample['transform']>(async (opts) => {
		const w = opts?.width ?? displayWidth;
		const h = opts?.height ?? displayHeight;
		const transformed: Partial<VideoSample> = {
			toVideoFrame: () => makeStubFrame(w, h, timestamp),
			close: vi.fn()
		};
		// SAFETY: test stub supplies the transformed VideoSample methods scaledFrame uses.
		return transformed as VideoSample;
	});
	const stub: Partial<VideoSample> = {
		displayWidth,
		displayHeight,
		timestamp,
		rotation,
		format: 'NV12',
		toVideoFrame: toVideoFrameSpy,
		transform: transformSpy,
		close: vi.fn()
	};
	// SAFETY: test stub supplies every VideoSample member ResilientVideoFrameDecoder reads.
	const sample = stub as VideoSample;
	return { sample, transformSpy, toVideoFrameSpy };
}

function makeSink(sample: VideoSample): Pick<VideoSampleSink, 'samples' | 'samplesAtTimestamps'> {
	return {
		async *samples() {
			yield sample;
		},
		async *samplesAtTimestamps() {
			yield sample;
		}
	};
}

describe('ResilientVideoFrameDecoder vertical 4K resolution and GPU frame handling', () => {
	it('preserves full 1920-line cover height for 4K landscape sources in 1080x1920 vertical exports', async () => {
		const { sample, transformSpy } = makeFakeVideoSample({
			displayWidth: 3840,
			displayHeight: 2160,
			timestamp: 0
		});
		const decoder = new ResilientVideoFrameDecoder(() => makeSink(sample), {
			width: 1080,
			height: 1920
		});

		const frame = await decoder.getFrame(0);
		expect(frame).not.toBeNull();
		// Must not shrink to 1080x608 and blow back up to 1920 lines.
		expect(frame!.height).toBe(1920);
		expect(frame!.width).toBe(3413);
		expect(frame!.referenceSize).toEqual({ width: 3840, height: 2160 });
		expect(transformSpy).toHaveBeenCalledWith({ width: 3413, height: 1920, fit: 'fill' });
		decoder.dispose();
	});

	it('returns native full-size 4K VideoFrame directly without transform when directGpuFrame is set', async () => {
		const { sample, transformSpy, toVideoFrameSpy } = makeFakeVideoSample({
			displayWidth: 3840,
			displayHeight: 2160,
			timestamp: 0,
			rotation: 0
		});
		const seenPreferences: string[] = [];
		const decoder = new ResilientVideoFrameDecoder(
			(pref) => {
				seenPreferences.push(pref);
				return makeSink(sample);
			},
			{
				width: 1080,
				height: 1920,
				hardwareAcceleration: 'prefer-hardware',
				directGpuFrame: true
			}
		);

		const frame = await decoder.getFrame(0);
		expect(seenPreferences).toEqual(['prefer-hardware']);
		expect(frame).not.toBeNull();
		expect(frame!.width).toBe(3840);
		expect(frame!.height).toBe(2160);
		expect(transformSpy).not.toHaveBeenCalled();
		expect(toVideoFrameSpy).toHaveBeenCalledTimes(1);
		decoder.dispose();
	});

	it('still normalizes rotated clips through transform even when directGpuFrame is set', async () => {
		const { sample, transformSpy } = makeFakeVideoSample({
			displayWidth: 2160,
			displayHeight: 3840,
			timestamp: 0,
			rotation: 90
		});
		const decoder = new ResilientVideoFrameDecoder(() => makeSink(sample), {
			width: 1080,
			height: 1920,
			directGpuFrame: true
		});

		const frame = await decoder.getFrame(0);
		expect(frame).not.toBeNull();
		expect(frame!.width).toBe(1080);
		expect(frame!.height).toBe(1920);
		expect(transformSpy).toHaveBeenCalledWith({ width: 1080, height: 1920, fit: 'fill' });
		decoder.dispose();
	});
});
