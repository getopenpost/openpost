import { ImageEditorAnimationError } from './animation-error';
import { errorStatus, toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';

/**
 * The message for an Image Editor failure. Local errors carry translated text; request and
 * network failures never show their raw text and use `context` through `#lib/errors.ts` instead,
 * or `undefined` so the caller's own fallback applies.
 */
export function imageEditorErrorMessage(cause: unknown, context?: string): string | undefined {
	if (!(cause instanceof ImageEditorAnimationError)) {
		if (!(cause instanceof Error)) return undefined;
		if (errorStatus(cause) !== undefined || cause instanceof TypeError) {
			return context ? toUserMessage(cause, context) : undefined;
		}
		return cause.message;
	}
	switch (cause.code) {
		case 'loop_conflict':
			return m.image_editor_animation_loop_conflict();
		case 'timing_conflict':
			return m.image_editor_animation_timing_conflict();
		case 'file_limit':
		case 'source_limit':
			return m.image_editor_animation_source_limit();
		case 'timing_limit':
			return m.image_editor_animation_limit();
		case 'export_limit':
		case 'output_limit':
			return m.image_editor_animation_export_help();
		case 'missing_media':
		case 'frame_missing':
			return m.image_editor_export_missing_media();
		case 'no_animation':
			return m.image_editor_animation_add_layer();
		case 'encode_failed':
		case 'decode_failed':
		case 'timeout':
			return m.image_editor_animation_failed();
	}
}
