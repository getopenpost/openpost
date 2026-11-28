export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function animationWindowFrames(
	seconds: number,
	durationInFrames: number,
	fps: number
): number {
	if (durationInFrames <= 1) return 0;
	return Math.max(1, Math.min(durationInFrames - 1, Math.round(fps * seconds)));
}
