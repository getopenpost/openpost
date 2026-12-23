/**
 * Create an editor project that already holds media and a cut timeline: the
 * Quick trim preset (files back to back) and Quick Cut project conversion.
 * Works for Cloud projects (with a Workspace) and local workspace-folder projects.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { CloudVideoProjectRepository } from '../cloud/project-repository';
import { importCloudProjectAssetFile } from '../cloud/import-project-assets';
import { importCopiedFile } from '../media/import.svelte';
import { mediaPool } from '../media/pool.svelte';
import { createProject, updateProject } from '../workspace-fs/projects';
import { sourceRangeItems, type SourceRangeClip } from '../timeline/actions/source-ranges';
import { createBlankProject } from './defaults';
import type { Project, TimelineItem, TimelineMarker } from './types';

export interface SeedSource {
	file: File;
	/** Kept ranges in source seconds; the whole file when absent. */
	ranges?: SourceRangeClip[];
}

export interface ProjectSeed {
	/** Fixed id, so a conversion that runs twice opens the same project. */
	id?: string;
	name: string;
	/** Clips in timeline order; a source may appear several times. */
	sources: SeedSource[];
	/** Markers in the source time of `sources[sourceIndex]`. */
	markers?: Array<{ sourceIndex: number; seconds: number; label: string }>;
	snapCutsToKeyframes?: boolean;
	/** Open the project in Quick trim (one source, kept ranges, instant export). */
	quickTrim?: boolean;
	/** Called with each source's media once imported, before the timeline is saved. */
	onImported?: (sourceIndex: number, media: MediaMetadata) => Promise<void>;
	/** How far the sources have come, from 0 to 1 across all of them. */
	onProgress?: (fraction: number) => void;
	signal?: AbortSignal;
}

export interface SeededProject {
	projectId: string;
	storage: 'cloud' | 'local';
}

function canvasFor(media: MediaMetadata | undefined) {
	if (!media || media.width <= 0 || media.height <= 0) return undefined;
	return {
		width: media.width % 2 === 0 ? media.width : media.width + 1,
		height: media.height % 2 === 0 ? media.height : media.height + 1,
		fps: media.fps > 0 ? Math.round(media.fps * 1000) / 1000 : 30
	};
}

interface SeededTimeline {
	items: TimelineItem[];
	markers: TimelineMarker[];
}

/** Clips and markers for the imported media, laid end to end on V1. */
function seededTimeline(
	project: Project,
	sources: readonly SeedSource[],
	media: readonly MediaMetadata[],
	markers: ProjectSeed['markers'] = []
): SeededTimeline {
	const timeline = project.timeline!;
	const videoTrack = timeline.tracks
		.filter((track) => track.kind === 'video')
		.toSorted((left, right) => right.order - left.order)[0];
	const audioTrack = timeline.tracks.find((track) => track.kind === 'audio');
	const fps = project.metadata.fps;
	const canvas = {
		width: project.metadata.width,
		height: project.metadata.height
	};
	const items: TimelineItem[] = [];
	const clipStarts: Array<{
		sourceIndex: number;
		range: SourceRangeClip;
		from: number;
	}> = [];
	const ends = new Map<string, number>();
	sources.forEach((source, sourceIndex) => {
		const entry = media[sourceIndex];
		if (!entry) return;
		const audioOnly = entry.tags.includes('audio');
		const trackId = (audioOnly ? audioTrack : videoTrack)?.id;
		if (!trackId) return;
		const ranges = source.ranges ?? [{ start: 0, end: entry.duration }];
		const from = ends.get(trackId) ?? 0;
		const created = sourceRangeItems(
			ranges.map((range) => ({ media: entry, range })),
			{ trackId, from, fps, canvas }
		);
		created.forEach((item, index) =>
			clipStarts.push({ sourceIndex, range: ranges[index]!, from: item.from })
		);
		const last = created.at(-1);
		if (last) ends.set(trackId, last.from + last.durationInFrames);
		items.push(...created);
	});
	const timelineMarkers = markers.flatMap((marker) => {
		const clip = clipStarts.find(
			(start) =>
				start.sourceIndex === marker.sourceIndex &&
				marker.seconds >= start.range.start &&
				marker.seconds < start.range.end
		);
		if (!clip) return [];
		return [
			{
				id: crypto.randomUUID(),
				frame: clip.from + Math.round((marker.seconds - clip.range.start) * fps),
				label: marker.label,
				color: '#f59e0b'
			}
		];
	});
	return { items, markers: timelineMarkers };
}

async function importLocal(projectId: string, file: File): Promise<MediaMetadata> {
	const id = await importCopiedFile(file, {
		projectId,
		onUnsupportedAudio: async () => 'import'
	});
	const media = mediaPool.get(id);
	if (!media || mediaPool.entry(id)?.status !== 'ready')
		throw new Error(`Could not import ${file.name}`);
	return media;
}

/** Create the project, import its sources and save the assembled timeline. */
export async function createSeededProject(
	seed: ProjectSeed,
	workspaceId: string | undefined
): Promise<SeededProject> {
	const project = createBlankProject(seed.name);
	if (seed.id) project.id = seed.id;
	if (seed.snapCutsToKeyframes) project.snapCutsToKeyframes = true;
	if (seed.quickTrim) project.quickTrim = true;
	const repository = workspaceId ? new CloudVideoProjectRepository<Project>(workspaceId) : null;
	const created = repository
		? await repository.createWithId(project.id, project.name, project)
		: (await createProject(project), null);
	const imported: MediaMetadata[] = [];
	const byFile = new Map<File, MediaMetadata>();
	for (const [index, source] of seed.sources.entries()) {
		seed.signal?.throwIfAborted();
		let media = byFile.get(source.file);
		if (!media) {
			media = repository
				? ((await importCloudProjectAssetFile({
						projectId: project.id,
						repository,
						file: source.file,
						onUnsupportedAudio: async () => 'import',
						onUploadProgress: (fraction) =>
							seed.onProgress?.((index + fraction) / seed.sources.length)
					})) ?? undefined)
				: await importLocal(project.id, source.file);
			if (!media) throw new Error(`Could not import ${source.file.name}`);
			byFile.set(source.file, media);
			await seed.onImported?.(index, media);
		}
		imported.push(media);
	}
	const canvas = canvasFor(imported.find((media) => !media.tags.includes('audio')));
	if (canvas) project.metadata = { ...project.metadata, ...canvas };
	const { items, markers } = seededTimeline(project, seed.sources, imported, seed.markers);
	project.timeline = { ...project.timeline!, items, markers };
	project.duration =
		items.reduce((end, item) => Math.max(end, item.from + item.durationInFrames), 0) /
		project.metadata.fps;
	if (repository && created) {
		await repository.save(created, project);
		await repository.flush();
	} else {
		await updateProject(project.id, {
			metadata: project.metadata,
			timeline: project.timeline,
			duration: project.duration,
			snapCutsToKeyframes: project.snapCutsToKeyframes,
			quickTrim: project.quickTrim
		});
	}
	return { projectId: project.id, storage: repository ? 'cloud' : 'local' };
}
