import { m } from '#lib/paraglide/messages.js';
import type { ProjectPresetId } from './project-presets';

export function projectPresetName(id: ProjectPresetId): string {
	switch (id) {
		case 'youtube-1080p':
			return m.video_editor_caption_preset_youtube();
		case 'vertical-9-16':
			return m.video_editor_project_preset_vertical();
		case 'instagram-square':
			return m.media_square();
		case 'instagram-portrait':
			return m.common_portrait();
	}
}
