import { m } from '#lib/paraglide/messages.js';
import { toUserMessage } from '#lib/errors.ts';

/** The file is the problem, not OpenPost, so nobody needs an error report about it. */
const unusableFile =
	/unsupported|unrecogni[sz]able|not supported|usable video or audio track|not a valid lottie|could not be decoded/i;

/** Why a file could not be added, in plain words. Decoder text never reaches the card. */
export function mediaImportFailureMessage(error: Error): string {
	return unusableFile.test(error.message)
		? m.video_editor_media_import_unsupported()
		: toUserMessage(error, m.video_editor_media_import_failed());
}
