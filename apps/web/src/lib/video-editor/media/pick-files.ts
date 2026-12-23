import { CAPTION_FILE_EXTENSIONS } from '../transcript/caption-files';

const MEDIA_TYPES = {
	'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'],
	'audio/*': ['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac'],
	'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'],
	'application/json': ['.json'],
	'application/zip': ['.lottie'],
	'text/plain': [...CAPTION_FILE_EXTENSIONS]
} satisfies Record<string, string[]>;

/** Safari and Firefox have no file system picker; a plain file field gives the same files. */
function pickWithInput(): Promise<File[]> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		input.accept = [
			'video/*',
			'audio/*',
			'image/*',
			'.mkv',
			'.json',
			'.lottie',
			...CAPTION_FILE_EXTENSIONS
		].join(',');
		input.hidden = true;
		// Some browsers only report the choice for a field in the document.
		document.body.append(input);
		const finish = () => {
			resolve([...(input.files ?? [])]);
			input.remove();
		};
		input.addEventListener('change', finish, { once: true });
		input.addEventListener('cancel', finish, { once: true });
		input.click();
	});
}

/** Lets someone choose video, audio, pictures and caption files. Closing the picker throws AbortError or returns none. */
export async function pickMediaFiles(): Promise<File[]> {
	if (!window.showOpenFilePicker) return pickWithInput();
	const handles = await window.showOpenFilePicker({
		multiple: true,
		types: [{ description: 'Media', accept: MEDIA_TYPES }]
	});
	return Promise.all(handles.map((handle) => handle.getFile()));
}
