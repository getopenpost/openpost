/**
 * Moves frames out to the generate panel and finished files back onto the
 * timeline.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { UserFacingError } from '#lib/errors.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryMediaMetadata } from '#lib/query/media.ts';
import { captureFrameNumber } from '../commands/cut-commands';
import { editorSession } from '../editor.svelte';
import { activeExportableSequence } from '../export/active-sequence.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { insertMediaAtFrame } from '../timeline/actions/insert-media';
import { resolveMediaBlob } from './resolve-media-blob';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

/** Marks project files that came from Media with the ID they have there. */
export const WORKSPACE_MEDIA_TAG = 'workspace-media:';

/** Saves a frame, by default the one under the playhead, to Media as a file that is cleaned up later. */
export async function saveCurrentFrame(
	workspaceId: string,
	frame = captureFrameNumber()
): Promise<string> {
	const project = activeExportableSequence()?.project ?? null;
	if (!project) throw new UserFacingError(m.video_editor_frame_save_failed());
	const { captureTimelineFrame } = await import('../preview/frame-capture');
	const file = await captureTimelineFrame(
		project,
		frame,
		'png',
		sequenceStore.activeDurationInFrames
	);
	const media = await uploadMediaFile({ workspaceId, file, retentionClass: 'temporary' });
	return media.id;
}

/** Whether Media can still open a file. One in the trash has no address. */
export async function inMedia(workspaceId: string, id: string): Promise<boolean> {
	const known = await queryMediaMetadata(workspaceId, [id], { force: true });
	return known.media.some((item) => item.id === id && item.url);
}

/** The Media ID of a project file, which is uploaded first when Media does not have it. */
export async function saveProjectMedia(workspaceId: string, media: MediaMetadata): Promise<string> {
	const saved = media.tags.find((tag) => tag.startsWith(WORKSPACE_MEDIA_TAG));
	if (saved) {
		const id = saved.slice(WORKSPACE_MEDIA_TAG.length);
		if (await inMedia(workspaceId, id)) return id;
	}
	const blob = await resolveMediaBlob(media);
	const uploaded = await uploadMediaFile({
		workspaceId,
		file: new File([blob], media.fileName, { type: media.mimeType }),
		retentionClass: 'temporary'
	});
	return uploaded.id;
}

const openTimeline = () => `${editorSession.project?.id} ${sequenceStore.activeSequenceId}`;

/** Imports finished files into the project and puts them at the playhead. Returns the first item. */
export async function placeGeneratedMedia(
	mediaIds: readonly string[],
	importMedia: (mediaId: string) => Promise<MediaMetadata | null>
): Promise<string | undefined> {
	const frame = timelineStore.currentFrame;
	const timeline = openTimeline();
	// All or nothing, so that trying again never adds a file twice.
	const files: MediaMetadata[] = [];
	for (const id of mediaIds) {
		const media = await importMedia(id);
		if (!media || openTimeline() !== timeline)
			throw new UserFacingError(m.editor_chat_generation_not_added());
		files.push(media);
	}
	return files.map((media) => insertMediaAtFrame(media, frame))[0];
}
