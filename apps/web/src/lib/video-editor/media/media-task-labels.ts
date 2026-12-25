/* Translated labels for background media tasks, shown in the editor status chip. */
import { m } from '#lib/paraglide/messages.js';
import { formatBytes as formatByteSize } from '#lib/byte-size.ts';
import type { MediaTask } from './media-tasks.svelte';

function formatBytes(bytes: number): string {
	return formatByteSize(bytes, { base: 'iec' }) ?? '—';
}

function mediaTaskKindLabel(task: MediaTask): string {
	switch (task.kind) {
		case 'import':
			return m.video_editor_task_importing();
		case 'proxy':
			return m.video_editor_task_proxy();
		case 'filmstrip':
			return m.video_editor_task_filmstrip();
		case 'animated-image':
			return m.video_editor_task_animated_image();
		case 'waveform':
			return m.video_editor_task_waveform();
		case 'scene-analysis':
			return m.video_editor_task_scene_analysis();
		case 'transcription':
			return m.video_editor_task_transcription();
		case 'beat-detection':
			return m.video_editor_task_beat_detection();
		case 'sound-sync':
			return m.video_editor_sync_by_sound();
		case 'voice-generation':
			return m.video_editor_task_voice_generation();
		case 'music-generation':
			return m.video_editor_local_music();
		case 'reverse-conform':
			return m.video_editor_task_reverse_conform();
		case 'upscale':
			return m.video_editor_task_upscale();
		case 'frame-interpolation':
			return m.video_editor_task_interpolation();
		case 'stabilize':
			return m.motion_task_stabilizing();
		case 'object-track':
			return m.motion_task_following();
		case 'project-export':
			return m.video_editor_task_project_export();
		case 'multicam':
			return m.video_editor_multicam_listening();
		case 'send-to-openpost':
			return m.video_editor_task_sending();
	}
}

export function mediaTaskStageLabel(task: MediaTask): string {
	if (task.status === 'cancelling' || task.stage === 'cancelling') {
		return m.compose_ai_cancelling();
	}
	if (task.status === 'queued') return m.common_queued();
	switch (task.stage) {
		case 'reading':
			return m.video_editor_task_reading();
		case 'probing':
			return m.video_editor_task_probing();
		case 'uploading':
			return m.video_editor_export_phase_uploading();
		case 'copying':
			return m.video_editor_task_copying();
		case 'saving':
			return m.video_editor_task_saving();
		case 'encoding':
			return m.image_editor_export_preview_encoding();
		case 'extracting':
			return m.video_editor_task_extracting();
		case 'decoding':
			return m.video_editor_beat_decoding();
	}
	if (task.kind === 'scene-analysis') {
		switch (task.stage) {
			case 'detecting':
				return m.video_editor_task_detecting_scenes();
			case 'thumbnails':
				return m.video_editor_task_scene_thumbnails();
			case 'loading-models':
				return m.video_editor_task_loading_models();
			case 'captioning':
				return m.video_editor_task_captioning_scenes();
			case 'indexing':
				return m.video_editor_task_indexing_scenes();
		}
	}
	if (task.kind === 'transcription') {
		switch (task.stage) {
			case 'downloading':
				return m.video_editor_transcribe_downloading();
			case 'preparing':
				return m.video_editor_transcribe_preparing();
			case 'decoding':
				return m.video_editor_beat_decoding();
			case 'transcribing':
				return m.video_editor_transcribing();
		}
	}
	if (task.kind === 'voice-generation') {
		switch (task.stage) {
			case 'downloading':
				return m.video_editor_local_ai_downloading();
			case 'preparing':
				return m.video_editor_local_ai_preparing();
			case 'generating':
				return m.video_editor_local_ai_generating();
			case 'finalizing':
				return m.video_editor_local_ai_finalizing();
		}
	}
	if (task.kind === 'music-generation') {
		switch (task.stage) {
			case 'downloading':
				return m.video_editor_local_music_downloading();
			case 'preparing':
				return m.video_editor_local_music_preparing();
			case 'generating':
				return m.video_editor_local_music_generating();
			case 'finalizing':
				return m.video_editor_local_music_finalizing();
		}
	}
	if (task.kind === 'reverse-conform') {
		return task.stage === 'rendering'
			? m.video_editor_task_rendering_reverse()
			: m.video_editor_task_reverse_conform();
	}
	if (task.kind === 'upscale' || task.kind === 'frame-interpolation') {
		if (task.stage === 'downloading-model') {
			return m.video_editor_task_downloading_motion_model();
		}
		if (task.stage === 'preparing') return m.video_editor_task_preparing_video();
		if (task.stage === 'rendering') return mediaTaskKindLabel(task);
	}
	return mediaTaskKindLabel(task);
}

export function mediaTaskMeta(task: MediaTask): string {
	if (task.receivedBytes != null && task.totalBytes) {
		return `${formatBytes(task.receivedBytes)} / ${formatBytes(task.totalBytes)}`;
	}
	if (task.completed != null && task.total) {
		return `${Math.min(task.completed, task.total)} / ${task.total}`;
	}
	// A task that has not reported progress yet reads as working, never "0%".
	if (task.progress !== null && task.progress > 0) {
		const percent = `${Math.round(task.progress * 100)}%`;
		if (task.etaSeconds != null && task.etaSeconds > 0) {
			const seconds = Math.max(1, Math.round(task.etaSeconds));
			return `${percent} · ${seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`}`;
		}
		return percent;
	}
	return m.video_editor_task_working();
}
