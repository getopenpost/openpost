import type { Project } from './types';
import { isValidProjectCreationSettings, type ProjectCreationSettings } from './project-presets';

export const MAX_PROJECT_NAME_LENGTH = 100;

/** What Project settings edits: the name, the canvas format and its background. */
export interface ProjectSettingsInput extends ProjectCreationSettings {
	name: string;
	backgroundColor?: string;
}

export type ProjectSettingsUpdate = Pick<Project, 'name' | 'metadata' | 'duration'>;

function isValidProjectSettings(project: Project, input: ProjectSettingsInput): boolean {
	const name = input.name.trim();
	return (
		name.length > 0 &&
		name.length <= MAX_PROJECT_NAME_LENGTH &&
		(input.backgroundColor === undefined || /^#[0-9a-f]{6}$/i.test(input.backgroundColor)) &&
		// A project may already use a frame rate the picker does not offer; keeping it is valid.
		isValidProjectCreationSettings({
			...input,
			fps: input.fps === project.metadata.fps ? 30 : input.fps
		})
	);
}

/**
 * The stored-project update for these settings, or null when they are invalid.
 * Frame numbers are kept, so a frame rate change changes playback timing.
 */
export function buildProjectSettingsUpdate(
	project: Project,
	input: ProjectSettingsInput
): ProjectSettingsUpdate | null {
	if (!isValidProjectSettings(project, input)) return null;
	const durationInFrames = (project.timeline?.items ?? []).reduce(
		(maximum, item) => Math.max(maximum, item.from + item.durationInFrames),
		0
	);
	return {
		name: input.name.trim(),
		metadata: {
			...project.metadata,
			width: input.width,
			height: input.height,
			fps: input.fps,
			...(input.backgroundColor && { backgroundColor: input.backgroundColor })
		},
		duration: durationInFrames / input.fps
	};
}
