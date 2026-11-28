<!-- Transcription controls for the selected media clip. -->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { editorSelection } from '$lib/video-editor/editor-selection.svelte';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { transcriptionService } from '$lib/video-editor/transcript/transcription-service.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import TranscriptionControls from '../transcription-controls.svelte';

	const shell = getEditorShell();
	const itemId = $derived(editorSelection.itemId);
	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const media = $derived(item?.mediaId ? mediaPool.get(item.mediaId) : undefined);
	const isMedia = $derived(item?.type === 'video' || item?.type === 'audio');
	const job = $derived(itemId ? transcriptionService.jobForItem(itemId) : undefined);
</script>

<TranscriptionControls
	hasTranscript={timelineStore.items.some(
		(candidate) =>
			candidate.type === 'subtitle' &&
			candidate.captionSource?.clipId === itemId &&
			!!candidate.cues?.length
	)}
	error={media?.hasAudio === false
		? m.video_editor_transcribe_no_audio()
		: itemId
			? transcriptionService.errorForItem(itemId)
			: undefined}
	canTranscribe={isMedia && media?.hasAudio !== false}
	busy={job !== undefined}
	status={job?.status}
	queuePosition={job ? transcriptionService.queuePosition(job.id) : null}
	queueTotal={transcriptionService.jobs.length}
	progress={job?.progress ?? null}
	coverage={itemId ? transcriptionService.incompleteCoverageForItem(itemId) : undefined}
	fallback={job?.fallback ?? null}
	onstart={(selection) => {
		if (itemId) void shell.tasks.transcribe(itemId, selection).then(shell.presentCommandResult);
	}}
	oncancel={() => {
		if (itemId) transcriptionService.cancelForItem(itemId);
	}}
/>
