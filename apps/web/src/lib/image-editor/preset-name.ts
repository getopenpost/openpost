import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorPreset } from './types';

/** The translated name of a built-in format, or the server name for custom presets. */
export function imageEditorPresetName(preset: Pick<ImageEditorPreset, 'key' | 'name'>): string {
	switch (preset.key) {
		case 'instagram-square':
			return m.image_editor_preset_instagram_square();
		case 'instagram-portrait':
			return m.image_editor_preset_instagram_portrait();
		case 'story-reel-slide':
			return m.image_editor_preset_story_slide();
		case 'linkedin-square':
			return m.image_editor_preset_linkedin_square();
		case 'linkedin-landscape':
			return m.image_editor_preset_linkedin_landscape();
		case 'x-landscape':
			return m.image_editor_preset_x_landscape();
		case 'youtube-thumbnail':
			return m.image_editor_preset_youtube_thumbnail();
		default:
			return preset.name;
	}
}
