/**
 * Numeric-only export timing and hardware counters, kept free of project or file data
 * so users can share diagnostics from real machines.
 */
import { isProfilingEnabled } from '#lib/performance/profiling.ts';

export type ExportAccelerationMode = 'hardware' | 'software';
export type ExportCompositionMode = 'gpu' | 'memory';

export interface SegmentTimingStats {
	decodeAndComposeMs: number;
	encodeSubmitMs: number;
	encodeWaitMs: number;
	flushMs: number;
	encoderOpens: number;
	encoderFlushes: number;
	gpuFrames: number;
	memoryFrames: number;
	passthroughFrames: number;
	hwEncodedFrames: number;
	swEncodedFrames: number;
	copiedFrames: number;
	staticFrames: number;
	partialFrames: number;
	repeatedFrames: number;
}

export interface HardwareProbeSummary {
	hwSupported: boolean;
	hwSingleFps: number;
	hwAggregateFps: number;
	hwSessions: number;
	hwOpenMs: number;
	hwFlushMs: number;
	hwGpuCanvasMs: number;
	swSingleFps: number;
	fallbackReason: string | null;
}

export interface ExportTimingReport {
	mode: ExportAccelerationMode;
	composition: ExportCompositionMode;
	width: number;
	height: number;
	fps: number;
	totalFrames: number;
	segments: number;
	hwWorkers: number;
	swWorkers: number;
	copyWorkers: number;
	probeMs: number;
	totalMs: number;
	finalizeMs: number;
	effectiveFps: number;
	decodeAndComposeMs: number;
	encodeSubmitMs: number;
	encodeWaitMs: number;
	flushMs: number;
	encoderOpens: number;
	encoderFlushes: number;
	gpuFrames: number;
	memoryFrames: number;
	passthroughFrames: number;
	hwEncodedFrames: number;
	swEncodedFrames: number;
	copiedFrames: number;
	staticFrames: number;
	partialFrames: number;
	repeatedFrames: number;
	probe: HardwareProbeSummary | null;
}

export function emptySegmentTimingStats(): SegmentTimingStats {
	return {
		decodeAndComposeMs: 0,
		encodeSubmitMs: 0,
		encodeWaitMs: 0,
		flushMs: 0,
		encoderOpens: 0,
		encoderFlushes: 0,
		gpuFrames: 0,
		memoryFrames: 0,
		passthroughFrames: 0,
		hwEncodedFrames: 0,
		swEncodedFrames: 0,
		copiedFrames: 0,
		staticFrames: 0,
		partialFrames: 0,
		repeatedFrames: 0
	};
}

export function mergeSegmentTimingStats(
	target: SegmentTimingStats,
	addition: SegmentTimingStats
): void {
	target.decodeAndComposeMs += addition.decodeAndComposeMs;
	target.encodeSubmitMs += addition.encodeSubmitMs;
	target.encodeWaitMs += addition.encodeWaitMs;
	target.flushMs += addition.flushMs;
	target.encoderOpens += addition.encoderOpens;
	target.encoderFlushes += addition.encoderFlushes;
	target.gpuFrames += addition.gpuFrames;
	target.memoryFrames += addition.memoryFrames;
	target.passthroughFrames += addition.passthroughFrames;
	target.hwEncodedFrames += addition.hwEncodedFrames;
	target.swEncodedFrames += addition.swEncodedFrames;
	target.copiedFrames += addition.copiedFrames;
	target.staticFrames += addition.staticFrames;
	target.partialFrames += addition.partialFrames;
	target.repeatedFrames += addition.repeatedFrames;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function finalizeExportTimingReport(input: {
	mode: ExportAccelerationMode;
	composition: ExportCompositionMode;
	width: number;
	height: number;
	fps: number;
	totalFrames: number;
	segments: number;
	hwWorkers: number;
	swWorkers: number;
	copyWorkers: number;
	probeMs: number;
	totalMs: number;
	finalizeMs: number;
	stats: SegmentTimingStats;
	probe: HardwareProbeSummary | null;
}): ExportTimingReport {
	const { stats } = input;
	const totalMs = Math.max(0.1, input.totalMs);
	return {
		mode: input.mode,
		composition: input.composition,
		width: input.width,
		height: input.height,
		fps: round1(input.fps),
		totalFrames: input.totalFrames,
		segments: input.segments,
		hwWorkers: input.hwWorkers,
		swWorkers: input.swWorkers,
		copyWorkers: input.copyWorkers,
		probeMs: round1(input.probeMs),
		totalMs: round1(totalMs),
		finalizeMs: round1(input.finalizeMs),
		effectiveFps: round1((input.totalFrames / totalMs) * 1000),
		decodeAndComposeMs: round1(stats.decodeAndComposeMs),
		encodeSubmitMs: round1(stats.encodeSubmitMs),
		encodeWaitMs: round1(stats.encodeWaitMs),
		flushMs: round1(stats.flushMs),
		encoderOpens: stats.encoderOpens,
		encoderFlushes: stats.encoderFlushes,
		gpuFrames: stats.gpuFrames,
		memoryFrames: stats.memoryFrames,
		passthroughFrames: stats.passthroughFrames,
		hwEncodedFrames: stats.hwEncodedFrames,
		swEncodedFrames: stats.swEncodedFrames,
		copiedFrames: stats.copiedFrames,
		staticFrames: stats.staticFrames,
		partialFrames: stats.partialFrames,
		repeatedFrames: stats.repeatedFrames,
		probe: input.probe
			? {
					...input.probe,
					hwSingleFps: round1(input.probe.hwSingleFps),
					hwAggregateFps: round1(input.probe.hwAggregateFps),
					hwOpenMs: round1(input.probe.hwOpenMs),
					hwFlushMs: round1(input.probe.hwFlushMs),
					hwGpuCanvasMs: round1(input.probe.hwGpuCanvasMs),
					swSingleFps: round1(input.probe.swSingleFps)
				}
			: null
	};
}

let latestReport: ExportTimingReport | null = null;

type GlobalWithTiming = typeof globalThis & {
	__openpostLastExportTiming?: ExportTimingReport;
};

/**
 * Store the latest numeric export timing summary and emit a DevTools User Timing
 * marker when profiling is enabled (`?profile=1`). Overwrites a single slot so
 * repeated exports do not retain history in memory.
 */
export function recordExportTimingReport(report: ExportTimingReport): void {
	latestReport = report;
	// SAFETY: diagnostic slot stores only fixed numeric counters for console inspection.
	(globalThis as GlobalWithTiming).__openpostLastExportTiming = report;
	if (!isProfilingEnabled() || !performance?.mark) return;
	const name = 'OpenPost/Export/Summary';
	try {
		performance.mark(name, {
			detail: {
				devtools: {
					dataType: 'marker',
					color: 'primary',
					properties: [
						['Mode', `${report.mode} (${report.composition})`],
						['Workers', `hw=${report.hwWorkers} sw=${report.swWorkers} copy=${report.copyWorkers}`],
						['Throughput', `${report.effectiveFps} fps (${report.totalMs} ms)`],
						['Probe', `${report.probeMs} ms`],
						['Flushes', `${report.encoderFlushes} (${report.flushMs} ms)`],
						['Encode wait', `${report.encodeWaitMs} ms`]
					]
				},
				report
			}
		});
		performance.clearMarks(name);
	} catch {
		// Performance markers are optional diagnostics and must never disrupt export.
	}
}

export function lastExportTimingReport(): ExportTimingReport | null {
	return latestReport;
}
