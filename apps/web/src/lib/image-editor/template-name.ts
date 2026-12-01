import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorTemplate } from './types';

/** The translated name of a built-in Image Editor template; workspace templates keep their own. */
export function imageEditorTemplateName(
	template: Pick<ImageEditorTemplate, 'id' | 'name' | 'built_in'>
): string {
	if (!template.built_in) return template.name;
	switch (template.id) {
		case 'builtin-quick-announcement':
			return m.image_editor_template_quick_announcement();
		case 'builtin-quote-card':
			return m.image_editor_template_quote_card();
		case 'builtin-how-to-carousel':
			return m.image_editor_template_how_to_carousel();
		case 'builtin-bold-announcement':
			return m.image_editor_template_bold_announcement();
		case 'builtin-photo-caption':
			return m.image_editor_template_photo_caption();
		case 'builtin-quiet-quote':
			return m.image_editor_template_quiet_quote();
		case 'builtin-carousel-opener':
			return m.image_editor_template_carousel_opener();
		case 'builtin-carousel-step':
			return m.image_editor_template_numbered_steps();
		case 'builtin-story-prompt':
			return m.image_editor_template_story_prompt();
		case 'builtin-story-photo':
			return m.image_editor_template_story_photo();
		case 'builtin-linkedin-insight':
			return m.image_editor_template_linkedin_insight();
		case 'builtin-linkedin-launch':
			return m.image_editor_template_linkedin_launch();
		case 'builtin-x-update':
			return m.image_editor_template_x_update();
		case 'builtin-youtube-focus':
			return m.image_editor_template_youtube_focus();
		case 'builtin-youtube-list':
			return m.image_editor_template_youtube_list();
		default:
			return template.name;
	}
}
