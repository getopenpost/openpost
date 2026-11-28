import { formatBytes } from '$lib/byte-size';
import { m } from '$lib/paraglide/messages';
import type { LocalModelFeature } from './model-manifest';

export function localModelFeatureLabel(feature: LocalModelFeature): string {
	switch (feature) {
		case 'transcription':
			return m.video_editor_model_feature_transcription();
		case 'speech-cleanup':
			return m.video_editor_model_feature_speech_cleanup();
		case 'scene-descriptions':
			return m.video_editor_model_feature_scene_descriptions();
		case 'scene-search':
			return m.video_editor_model_feature_scene_search();
		case 'visual-search':
			return m.video_editor_model_feature_visual_search();
		case 'voice':
			return m.video_editor_model_feature_voice();
		case 'music':
			return m.video_editor_model_feature_music();
		case 'smooth-motion':
			return m.video_editor_model_feature_smooth_motion();
	}
}

/** The one-line consent note a feature shows next to its action before the first download. */
export function modelDownloadNote(bytes: number): string {
	return m.video_editor_model_download_note({ size: formatBytes(bytes, { base: 'si' }) ?? '' });
}
