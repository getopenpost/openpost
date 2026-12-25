import { m } from '#lib/paraglide/messages.js';
import { mediaTaskId, mediaTasks } from '../../media/media-tasks.svelte';
import type { MatchedRecordings } from './match-recordings';
import { syncMediaBySound } from './sync-media';

/** Runs one sync at a time as a background task with progress and Cancel. */
export async function runSoundSync(mediaIds: string[]): Promise<MatchedRecordings> {
	const id = mediaTaskId('sound-sync', 'project');
	const controller = new AbortController();
	const revision = mediaTasks.start({
		id,
		kind: 'sound-sync',
		label: m.video_editor_sync_files({ count: new Set(mediaIds).size }),
		progress: 0,
		onCancel: () => controller.abort()
	});
	try {
		return await syncMediaBySound({
			mediaIds,
			signal: controller.signal,
			onProgress: (progress) => mediaTasks.update(id, { progress }, revision)
		});
	} finally {
		mediaTasks.finish(id, revision);
	}
}
