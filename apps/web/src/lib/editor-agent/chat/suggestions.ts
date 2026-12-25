import { m } from '#lib/paraglide/messages.js';
import type { ChatSelectionKind } from './listed-commands';

/** Common requests that fit what is selected. */
export function chatSuggestions(
	kind: 'video' | 'image',
	selected: ChatSelectionKind | undefined
): string[] {
	switch (selected) {
		case 'text':
			return [
				m.editor_chat_try_bigger(),
				m.editor_chat_try_readable(),
				m.editor_chat_try_shorter()
			];
		case 'audio':
			return [m.editor_chat_try_clean_voice(), m.editor_chat_try_music()];
		case 'video':
			return [m.editor_chat_try_pauses(), m.editor_chat_try_captions(), m.editor_chat_try_colors()];
		case 'picture':
			return kind === 'image'
				? [m.editor_chat_try_cutout(), m.editor_chat_try_colors(), m.editor_chat_try_closer()]
				: [m.editor_chat_try_colors(), m.editor_chat_try_closer()];
	}
	return kind === 'video'
		? [m.editor_chat_try_pauses(), m.editor_chat_try_captions(), m.editor_chat_try_vertical()]
		: [m.editor_chat_try_title(), m.editor_chat_try_story(), m.editor_chat_try_check()];
}
