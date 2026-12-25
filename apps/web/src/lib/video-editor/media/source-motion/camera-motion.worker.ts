/**
 * Dedicated worker that measures camera motion across a requested source time
 * range (starting from the keyframe at or before `startSeconds`), or probes
 * keyframe split timestamps without decoding packets.
 */
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import type { AnalysisWorkerResponse } from '../analysis-worker-client';
import { analyzeVideoTrackRange, type CameraMotionRangeResult } from './camera-motion-range';

export interface CameraMotionRequest {
	blob: Blob;
	videoStreamIndex?: number;
	startSeconds?: number;
	endSeconds?: number;
	/** Optional working max edge (default 160). */
	workEdge?: number;
	/** When set, return only keyframe timestamps near these target seconds (no decode). */
	probeKeyframesNear?: number[];
}

export type CameraMotionWorkerPayload =
	| CameraMotionRangeResult
	| { keyframes: number[]; duration: number };

function reply(message: AnalysisWorkerResponse<CameraMotionWorkerPayload>): void {
	self.postMessage(message);
}

self.onmessage = async (event: MessageEvent<CameraMotionRequest>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track =
			event.data.videoStreamIndex === undefined
				? await input.getPrimaryVideoTrack()
				: ((await input.getVideoTracks())[event.data.videoStreamIndex] ?? null);
		if (!track) throw new Error('This source has no video track');

		if (event.data.probeKeyframesNear) {
			const duration = await track.computeDuration();
			const packets = new EncodedPacketSink(track);
			const keyframes: number[] = [];
			for (const target of event.data.probeKeyframesNear) {
				const kf = await packets.getKeyPacket(target, { metadataOnly: true });
				if (kf) keyframes.push(kf.timestamp);
			}
			reply({ type: 'result', analysis: { keyframes, duration } });
			return;
		}

		const analysis = await analyzeVideoTrackRange(track, {
			startSeconds: event.data.startSeconds,
			endSeconds: event.data.endSeconds,
			workEdge: event.data.workEdge,
			onProgress: (progress) => reply({ type: 'progress', progress })
		});
		reply({ type: 'result', analysis });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
