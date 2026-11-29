/*
 * "Same as source" exports: the container and codec the sources would be
 * copied in, and, for Quick trim, a ready-to-queue job when the whole main
 * sequence can be copied without re-encoding. Anything less certain returns
 * null so the caller opens the Export dialog instead.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import type { MediaPreparationStatus } from '../media/pool.svelte';
import { assessExportPreflight } from '../media/export-preflight';
import { containerForSource, isVideoContainer, type VideoContainer } from './container-formats';
import { referencedMedia } from './export-plan';
import { outcomeSettings, type ExportOutcomeContext } from './export-presets';
import { planInstantExport, type InstantSourceInfo } from './instant-plan';
import { probeInstantSources } from './instant-sources';
import { buildRenderQueueJob, type RenderQueueRange } from './render-queue-job';
import type { RenderQueueJob } from './render-queue-store';

interface SourceOutcomeInput {
	project: Project;
	media: readonly MediaMetadata[];
	sources: ReadonlyMap<string, InstantSourceInfo>;
	range: RenderQueueRange;
	hasCaptions: boolean;
}

/**
 * Container and codec of the first video source, when copying the sources
 * would work. Cuts off keyframes still count: the dialog offers to snap them.
 */
export function sourceOutcome(input: SourceOutcomeInput): ExportOutcomeContext['source'] {
	const { project, media, sources } = input;
	const firstVideo = (project.timeline?.items ?? []).find(
		(item) => item.type === 'video' && item.mediaId
	);
	const entry = firstVideo?.mediaId
		? media.find((candidate) => candidate.id === firstVideo.mediaId)
		: undefined;
	const stream = firstVideo?.mediaId ? sources.get(firstVideo.mediaId)?.video : undefined;
	if (!entry || !stream) return undefined;
	const container = containerForSource(entry.mimeType, entry.fileName);
	const format: VideoContainer = isVideoContainer(container) ? container : 'mp4';
	const plan = planInstantExport({
		project,
		media,
		sources,
		settings: {
			format,
			codec: stream.codec,
			width: project.metadata.width,
			height: project.metadata.height,
			range: input.range,
			subtitleMode: input.hasCaptions ? 'sidecar' : 'none'
		}
	});
	const blockersBesideCuts = plan.blockers.filter(
		(blocker) => blocker.code !== 'keyframe' && blocker.code !== 'out-point'
	);
	return plan.kind !== 'render' || blockersBesideCuts.length === 0
		? { format, codec: stream.codec }
		: undefined;
}

interface InstantJobInput {
	/** The main sequence, frozen for export. */
	project: Project;
	media: readonly MediaMetadata[];
	mediaStatuses: Readonly<Record<string, MediaPreparationStatus | undefined>>;
	signal?: AbortSignal;
}

/**
 * A queued "Same as source" export of the whole sequence when it is a pure
 * packet copy (video and audio copied); otherwise null.
 */
// fallow-ignore-next-line unused-export -- editor-shell.svelte.ts loads it through a destructured dynamic import, which Fallow does not trace.
export async function buildInstantSourceJob(
	input: InstantJobInput
): Promise<RenderQueueJob | null> {
	const { project, media } = input;
	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	if (items.some((item) => item.type === 'subtitle' && !item.disabled)) return null;
	const range = {
		startFrame: 0,
		endFrame: items.reduce((end, item) => Math.max(end, item.from + item.durationInFrames), 0)
	};
	if (range.endFrame <= 0) return null;
	const sources = await probeInstantSources(referencedMedia(project, media), input.signal);
	const source = sourceOutcome({
		project,
		media,
		sources,
		range,
		hasCaptions: false
	});
	if (!source) return null;
	const { width, height } = project.metadata;
	const settings = outcomeSettings('source', { width, height, source });
	const plan = planInstantExport({
		project,
		media,
		sources,
		settings: {
			format: settings.format,
			codec: settings.codec,
			width,
			height,
			range,
			subtitleMode: 'none'
		}
	});
	if (plan.kind !== 'instant') return null;
	const queueSettings = {
		format: settings.format,
		codec: settings.codec,
		quality: settings.quality,
		width,
		height,
		subtitleMode: 'none' as const
	};
	const preflight = assessExportPreflight({
		settings: { ...queueSettings, range },
		fps: project.metadata.fps,
		projectWidth: width,
		projectHeight: height,
		items,
		tracks: timeline?.tracks ?? [],
		transitions: timeline?.transitions ?? [],
		// Nothing is encoded: an unknown encoder keeps the check pending and sends the person to the dialog.
		codecSupported: true,
		audioEncoderSupported: undefined,
		mediaStatuses: input.mediaStatuses,
		media,
		plan,
		streamingOutputAvailable: Boolean(globalThis.navigator?.storage?.getDirectory)
	});
	if (!preflight.canExport) return null;
	return {
		...buildRenderQueueJob({
			project,
			settings: queueSettings,
			preflight,
			tracks: timeline?.tracks ?? [],
			items,
			transitions: timeline?.transitions ?? [],
			compositions: timeline?.compositions ?? [],
			masterVolumeDb: timeline?.masterVolumeDb,
			masterMuted: timeline?.masterMuted,
			busAudioEq: timeline?.busAudioEq
		}),
		destination: 'project'
	};
}
