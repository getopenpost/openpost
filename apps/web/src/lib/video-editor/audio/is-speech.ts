import { mediaPool } from '../media/pool.svelte';
import type { TimelineItem } from '../project/types';
import { transcriptionService } from '../transcript/transcription-service.svelte';

/** Whether a clip most likely carries a voice: a video, a recording, or a file with a transcript. */
export function isSpeechClip(item: TimelineItem): boolean {
	if (item.type === 'video') return true;
	if (!item.mediaId) return false;
	const tags = mediaPool.get(item.mediaId)?.tags;
	if (tags?.some((tag) => tag === 'voiceover' || tag === 'recorded')) return true;
	return transcriptionService.sourceTranscriptStatus(item.mediaId) === 'ready';
}
