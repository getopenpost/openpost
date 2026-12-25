/** Read-only export snapshots for Main and every reusable sequence. */

import type {
	Project,
	ProjectResolution,
	ProjectTimeline,
	SubComposition,
	TimelineItem
} from '../project/types';
import type { TimelineSnapshot } from '../timeline/commands/types';
import { definitionReference } from '../definitions/types';
import { definitionStatus } from '../definitions/status.svelte';
import { definitionsInUse } from '../definitions/usage';

export interface ExportableSequence {
	id: string | null;
	name: string;
	durationInFrames: number;
	hasRenderableBackground: boolean;
	project: Project;
}

function copy<T>(value: T): T {
	return structuredClone(value);
}

function durationInFrames(items: readonly TimelineItem[]): number {
	return items.reduce((maximum, item) => Math.max(maximum, item.from + item.durationInFrames), 0);
}

function liveTimeline(snapshot: TimelineSnapshot): ProjectTimeline {
	return {
		tracks: copy(snapshot.tracks),
		items: copy(snapshot.items),
		transitions: copy(snapshot.transitions),
		markers: copy(snapshot.markers),
		inPoint: snapshot.inPoint ?? undefined,
		outPoint: snapshot.outPoint ?? undefined,
		currentFrame: snapshot.currentFrame,
		scrollPosition: snapshot.scrollPosition,
		pointerTracks: copy(snapshot.pointerTracks ?? []),
		masterVolumeDb: snapshot.masterVolumeDb,
		masterMuted: snapshot.masterMuted,
		busAudioEq: copy(snapshot.busAudioEq)
	};
}

/** A sequence background counts as content unless it is fully transparent. */
function hasOpaqueBackground(color: string | undefined): boolean {
	if (!color) return false;
	const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/i.exec(color);
	const alpha = hex?.[1] ?? hex?.[2];
	return alpha === undefined || Number.parseInt(alpha, 16) > 0;
}

function effectiveCompositions(
	snapshot: TimelineSnapshot,
	activeSequenceId: string | null
): SubComposition[] {
	return snapshot.sequenceRegistry.compositions.map((composition) => {
		if (composition.id !== activeSequenceId) return copy(composition);
		const timeline = liveTimeline(snapshot);
		const itemDuration = durationInFrames(timeline.items);
		return {
			...copy(composition),
			items: timeline.items,
			tracks: timeline.tracks,
			transitions: timeline.transitions ?? [],
			markers: timeline.markers,
			inPoint: timeline.inPoint ?? null,
			outPoint: timeline.outPoint ?? null,
			pointerTracks: timeline.pointerTracks,
			masterVolumeDb: timeline.masterVolumeDb,
			masterMuted: timeline.masterMuted,
			busAudioEq: timeline.busAudioEq,
			durationInFrames: itemDuration
		};
	});
}

function projectForTimeline(
	project: Project,
	name: string,
	resolution: ProjectResolution,
	timeline: ProjectTimeline,
	compositions: SubComposition[],
	topLevelSequenceIds: string[],
	explicitDurationInFrames?: number
): Project {
	const frames = explicitDurationInFrames ?? durationInFrames(timeline.items);
	return {
		...copy(project),
		name,
		duration: resolution.fps > 0 ? frames / resolution.fps : 0,
		metadata: copy(resolution),
		timeline: {
			...copy(timeline),
			compositions: copy(compositions),
			topLevelSequenceIds: [...topLevelSequenceIds]
		}
	};
}

export function createExportableSequences(
	project: Project,
	snapshot: TimelineSnapshot,
	activeSequenceId: string | null
): ExportableSequence[] {
	const compositions = effectiveCompositions(snapshot, activeSequenceId);
	const topLevelSequenceIds = snapshot.sequenceRegistry.topLevelSequenceIds;
	const rootTimeline =
		activeSequenceId === null
			? liveTimeline(snapshot)
			: copy(snapshot.sequenceRegistry.rootTimeline);
	const rootResolution = copy(snapshot.sequenceRegistry.rootResolution);
	if (project.definitions?.length)
		project = {
			...project,
			// What the preview refused stays out, so the export shows the same plain cut.
			definitions: definitionsInUse(project.definitions, {
				timeline: { ...rootTimeline, compositions }
			})?.filter((definition) => !definitionStatus.problemsOf(definitionReference(definition)))
		};
	const rootProject = projectForTimeline(
		project,
		project.name,
		rootResolution,
		rootTimeline,
		compositions,
		topLevelSequenceIds
	);
	const orderedCompositionIds = [
		...topLevelSequenceIds,
		...compositions.map(({ id }) => id)
	].filter((id, index, ids) => ids.indexOf(id) === index);
	const compositionById = new Map(compositions.map((composition) => [composition.id, composition]));

	return [
		{
			id: null,
			name: project.name,
			durationInFrames: durationInFrames(rootTimeline.items),
			hasRenderableBackground: false,
			project: rootProject
		},
		...orderedCompositionIds.flatMap((id): ExportableSequence[] => {
			const composition = compositionById.get(id);
			if (!composition) return [];
			const resolution: ProjectResolution = {
				width: composition.width,
				height: composition.height,
				fps: composition.fps,
				backgroundColor: composition.backgroundColor
			};
			const timeline: ProjectTimeline = {
				tracks: copy(composition.tracks),
				items: copy(composition.items),
				transitions: copy(composition.transitions),
				markers: copy(composition.markers ?? []),
				inPoint: composition.inPoint ?? undefined,
				outPoint: composition.outPoint ?? undefined,
				pointerTracks: copy(composition.pointerTracks ?? []),
				masterVolumeDb: composition.masterVolumeDb,
				masterMuted: composition.masterMuted,
				busAudioEq: copy(composition.busAudioEq)
			};
			return [
				{
					id,
					name: composition.name,
					durationInFrames: composition.durationInFrames || durationInFrames(composition.items),
					hasRenderableBackground: hasOpaqueBackground(composition.backgroundColor),
					project: projectForTimeline(
						project,
						composition.name,
						resolution,
						timeline,
						compositions,
						topLevelSequenceIds,
						composition.durationInFrames || durationInFrames(composition.items)
					)
				}
			];
		})
	];
}
