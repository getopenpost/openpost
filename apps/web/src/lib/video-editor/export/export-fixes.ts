/**
 * What stands between an export and the instant path, in the order a person
 * should fix it: the reasons the export dialog lists under its path banner and
 * the one-click fixes agents receive from `export_preflight`.
 */

import type { InstantBlocker, InstantFix, InstantPlan, SnapOption } from './instant-plan';
import type { SpliceDiagnosis, SpliceRefusal } from './splice-reasons';

/** One clip edge moved to a clean cut: a keyframe for an in-point, a decode-order cut for an out-point. */
export interface KeyframeCut {
	itemId: string;
	edge: 'start' | 'end';
	/** Source time the edge moves to. */
	sourceSeconds: number;
	/** Signed timeline frames the edge moves by; positive moves it later in the source. */
	deltaFrames: number;
	deltaSeconds: number;
}

export type ExportReason =
	| {
			kind: 'cuts';
			/** Every cut that blocks the instant path, with the snap that fixes it. */
			cuts: KeyframeCut[];
			itemIds: string[];
			/** Net timeline change in seconds when every cut snaps. */
			deltaSeconds: number;
			frame?: number;
	  }
	| { kind: 'blocker'; blocker: InstantBlocker }
	| { kind: 'splice'; refusal: SpliceRefusal };

const CUT_CODES = new Set<InstantBlocker['code']>(['keyframe', 'out-point']);

/** Codes a person can act on come first; facts about the device or sources come last. */
const PRIORITY = new Map<InstantBlocker['code'], number>([
	['gap', 1],
	['output-size', 2],
	['video-codec', 2],
	['container', 2],
	['captions-burn', 2],
	['captions-embed', 2],
	['canvas-size', 3],
	['overlay', 4],
	['transition', 4],
	['edited-video', 4],
	['multiple-tracks', 4],
	['frame-rate', 5],
	['hdr-source', 5],
	['source-mismatch', 6]
]);

function priority(code: InstantBlocker['code']): number {
	return PRIORITY.get(code) ?? 5;
}

function nearer(previous?: SnapOption, next?: SnapOption): SnapOption | undefined {
	if (!previous) return next;
	if (!next) return previous;
	return Math.abs(next.deltaSeconds) < Math.abs(previous.deltaSeconds) ? next : previous;
}

/**
 * The snap for every cut that blocks the instant path, choosing the nearer clean
 * cut so the edit changes as little as possible.
 */
function keyframeCutsFor(blockers: readonly InstantBlocker[]): KeyframeCut[] {
	const cuts = new Map<string, KeyframeCut>();
	for (const blocker of blockers) {
		const fix = blocker.fix;
		if (!CUT_CODES.has(blocker.code) || fix?.kind !== 'snap-cut') continue;
		const option = nearer(fix.previous, fix.next);
		if (!option) continue;
		cuts.set(`${fix.itemId}:${fix.edge}`, {
			itemId: fix.itemId,
			edge: fix.edge,
			sourceSeconds: option.sourceSeconds,
			deltaFrames: option.deltaFrames,
			deltaSeconds: option.deltaSeconds
		});
	}
	return [...cuts.values()];
}

/** Net change in output length when the cuts snap: start edges move against the clip. */
export function keyframeCutsDeltaSeconds(cuts: readonly KeyframeCut[]): number {
	return cuts.reduce(
		(sum, cut) => sum + (cut.edge === 'start' ? -cut.deltaSeconds : cut.deltaSeconds),
		0
	);
}

/**
 * Up to `limit` reasons an export renders instead of copying, most actionable
 * first. Cuts between keyframes collapse into one reason with one snap fix.
 */
export function exportReasons(plan: InstantPlan, limit = 3): ExportReason[] {
	if (plan.kind !== 'render') return [];
	const reasons: ExportReason[] = [];
	const allCutBlockers = plan.blockers.filter((blocker) => CUT_CODES.has(blocker.code));
	// A cut with no clean cut to move to (for example a jump cut whose only
	// keyframe lies in removed source) stays a reason of its own, without a fix.
	const cutBlockers = allCutBlockers.filter((blocker) => keyframeCutsFor([blocker]).length > 0);
	const stuckCut = allCutBlockers.find((blocker) => !cutBlockers.includes(blocker));
	const cuts = keyframeCutsFor(cutBlockers);
	const seen = new Set<string>();
	const rest = plan.blockers
		.filter((blocker) => !CUT_CODES.has(blocker.code))
		.filter((blocker) => {
			// One reason per code and fix kind; overlays stay separate so each names its item.
			const key =
				blocker.code === 'overlay' ? `overlay:${blocker.itemIds.join(',')}` : blocker.code;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.toSorted((left, right) => priority(left.code) - priority(right.code));
	const actionable = rest.filter((blocker) => priority(blocker.code) <= 3);
	reasons.push(...actionable.map((blocker) => ({ kind: 'blocker' as const, blocker })));
	if (cuts.length > 0) {
		reasons.push({
			kind: 'cuts',
			cuts,
			itemIds: [...new Set(cutBlockers.flatMap((blocker) => blocker.itemIds))],
			deltaSeconds: keyframeCutsDeltaSeconds(cuts),
			frame: cutBlockers.map((blocker) => blocker.frame).find((frame) => frame !== undefined)
		});
	}
	if (stuckCut) reasons.push({ kind: 'blocker', blocker: { ...stuckCut, fix: undefined } });
	reasons.push(
		...rest
			.filter((blocker) => !actionable.includes(blocker))
			.map((blocker) => ({ kind: 'blocker' as const, blocker }))
	);
	return reasons.slice(0, limit);
}

/**
 * Merge instant-export reasons with named splice refusals so the dialog surfaces setting fixes
 * (such as Draft quality or high source bitrate) and source limits even when pure instant export
 * is unavailable.
 */
export function exportReasonsWithSplices(
	plan: InstantPlan,
	splice: SpliceDiagnosis | undefined,
	limit = 3
): ExportReason[] {
	const base = exportReasons(plan, limit);
	if (plan.kind !== 'render' || !splice || splice.refusals.length === 0) return base;
	const instantReachable = exportFixesReachInstant(plan);
	const coveredFixes = new Set<string>();
	const coveredCodes = new Set<string>();
	for (const reason of base) {
		if (reason.kind === 'blocker') {
			coveredCodes.add(reason.blocker.code);
			if (reason.blocker.fix && instantReachable) coveredFixes.add(reason.blocker.fix.kind);
		}
	}
	const replacedBlockers = new Set<InstantBlocker['code']>();
	const spliceReasons: ExportReason[] = [];
	const matchingBlocker = (code: SpliceRefusal['code']): InstantBlocker['code'] | null => {
		switch (code) {
			case 'output-size':
				return 'output-size';
			case 'output-codec':
				return 'video-codec';
			case 'output-container':
				return 'container';
			case 'frame-rate':
				return 'frame-rate';
			case 'transition':
				return 'transition';
			case 'clip-edited':
				return 'edited-video';
			case 'source-hdr':
				return 'hdr-source';
			default:
				return null;
		}
	};
	for (const refusal of splice.refusals) {
		const matched = matchingBlocker(refusal.code);
		if (matched && coveredCodes.has(matched)) {
			const actionableFix =
				refusal.fix &&
				refusal.fix.kind !== 'show-on-timeline' &&
				!coveredFixes.has(refusal.fix.kind);
			if (!actionableFix) continue;
			// Replace the unclickable instant blocker with the actionable splice setting fix.
			replacedBlockers.add(matched);
		}
		spliceReasons.push({ kind: 'splice', refusal });
	}
	if (spliceReasons.length === 0) return base;
	const filteredBase =
		replacedBlockers.size > 0
			? base.filter(
					(reason) => reason.kind !== 'blocker' || !replacedBlockers.has(reason.blocker.code)
				)
			: base;
	const actionableSplice = spliceReasons.filter(
		(reason) =>
			reason.kind === 'splice' &&
			reason.refusal.fix !== undefined &&
			reason.refusal.fix.kind !== 'show-on-timeline'
	);
	const infoSplice = spliceReasons.filter((reason) => !actionableSplice.includes(reason));
	return [...actionableSplice, ...filteredBase, ...infoSplice].slice(0, limit);
}

/**
 * Whether the offered fixes together make the export instant. When something
 * without a fix (a title, a transition, a frame rate) forces a render anyway,
 * fixes that change the edit or the settings gain nothing and are not offered.
 */
export function exportFixesReachInstant(plan: InstantPlan): boolean {
	if (plan.kind !== 'render') return false;
	return exportReasons(plan, Number.POSITIVE_INFINITY).every(
		(reason) =>
			reason.kind === 'cuts' || (reason.kind === 'blocker' && fixReachesInstant(reason.blocker.fix))
	);
}

/**
 * Fixes the export dialog applies in one click that remove their reason. A
 * canvas change or "Show on timeline" leaves the render in place, so the
 * dialog renders no button for them and they never count toward instant.
 */
export function fixReachesInstant(fix: InstantFix | undefined): boolean {
	switch (fix?.kind) {
		case 'close-gap':
		case 'use-source-size':
		case 'use-source-codec':
		case 'use-container':
		case 'use-sidecar-captions':
			return true;
		default:
			return false;
	}
}

/**
 * Seconds an export is likely to take on this device: packet copy is bound by
 * storage throughput, a render by frames encoded.
 */
export function estimateExportSeconds(input: {
	kind: InstantPlan['kind'];
	estimatedBytes: number;
	durationSeconds: number;
	width: number;
	height: number;
	fps: number;
	/** Share of exported frames that keep their source coded pictures (0..1). */
	keptShare?: number;
}): number {
	if (input.kind === 'instant') return 0.2 + input.estimatedBytes / 150_000_000;
	// Audio encodes faster than real time by a wide margin.
	const audioSeconds = input.durationSeconds / 40;
	if (input.kind === 'instant-video')
		return 0.3 + input.estimatedBytes / 150_000_000 + audioSeconds;
	const kept = Math.max(0, Math.min(1, input.keptShare ?? 0));
	const megapixels = Math.max(0.1, (input.width * input.height) / 1_000_000);
	// About 120 frames per second at 1080p with hardware encoding, scaling with pixel count.
	const framesPerSecond = 250 / megapixels;
	const renderedSeconds = input.durationSeconds * (1 - kept);
	const splicedSeconds =
		kept > 0
			? (input.estimatedBytes * kept) / 80_000_000 + (input.durationSeconds * kept) / 100
			: 0;
	return (
		(renderedSeconds > 0 ? 1 : 0.4) +
		(renderedSeconds * Math.max(1, input.fps)) / framesPerSecond +
		splicedSeconds +
		audioSeconds
	);
}
