/** Pure frame-mapping math for Lottie clips, kept separate from the dotLottie WASM runtime. */

export interface LottieFrameMapInput {
	localFrame: number;
	projectFps: number;
	speed: number;
	totalFrames: number;
	frameRate: number;
	loop: boolean;
	reversed?: boolean;
	loopMode?: 'loop' | 'pingpong';
	segmentStart?: number;
	segmentEnd?: number;
}

/** Map a project frame onto an inclusive Lottie source segment. */
export function mapTimelineFrameToLottieFrame({
	localFrame,
	projectFps,
	speed,
	totalFrames,
	frameRate,
	loop,
	reversed = false,
	loopMode = 'loop',
	segmentStart,
	segmentEnd
}: LottieFrameMapInput): number {
	if (totalFrames <= 0 || projectFps <= 0 || frameRate <= 0) return 0;
	const maxFrame = totalFrames - 1;
	const start = Math.max(0, Math.min(segmentStart ?? 0, maxFrame));
	const end = Math.max(start, Math.min(segmentEnd ?? maxFrame, maxFrame));
	const span = end - start;
	if (span <= 0) return start;

	const elapsed = (localFrame / projectFps) * speed * frameRate;
	let offset: number;
	if (!loop) {
		offset = Math.max(0, Math.min(elapsed, span));
	} else if (loopMode === 'pingpong') {
		const period = span * 2;
		const position = ((elapsed % period) + period) % period;
		offset = position <= span ? position : period - position;
	} else {
		const frameCount = span + 1;
		offset = ((elapsed % frameCount) + frameCount) % frameCount;
	}
	const frame = reversed ? end - offset : start + offset;
	return Math.max(start, Math.min(frame, end));
}
