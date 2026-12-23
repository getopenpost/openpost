import { m } from '#lib/paraglide/messages.js';
import { toUserMessage } from '#lib/errors.ts';

/** Why a file could not be added, in plain words. Decoder text never reaches the card. */
export function mediaImportFailureMessage(error: Error): string {
	return /unsupported|unrecogni[sz]able|not supported/i.test(error.message)
		? m.video_editor_media_import_unsupported()
		: toUserMessage(error, m.video_editor_media_import_failed());
}
