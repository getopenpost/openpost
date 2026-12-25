import { CAPTION_FILE_EXTENSIONS } from '../transcript/caption-files';

const MEDIA_TYPES = {
	'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'],
	'audio/*': ['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac'],
	'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'],
	'application/json': ['.json'],
	'application/zip': ['.lottie'],
	'text/plain': [...CAPTION_FILE_EXTENSIONS]
} satisfies Record<string, string[]>;

const SUPPORTED_MEDIA_EXTENSIONS = new Set(
	Object.values(MEDIA_TYPES)
		.flat()
		.map((ext) => ext.toLowerCase())
);

const PATH_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const MAX_FOLDER_DEPTH = 4;

/** Whether a filename has an extension the Video Editor can import. */
export function isSupportedMediaFileName(name: string): boolean {
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return false;
	return SUPPORTED_MEDIA_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/** Recursively reads supported media and caption files from a directory handle in sorted order. */
export async function collectDirectoryMediaFiles(
	directory: FileSystemDirectoryHandle,
	maxDepth = MAX_FOLDER_DEPTH
): Promise<File[]> {
	const collected: Array<{ path: string; file: File }> = [];
	async function walk(
		handle: FileSystemDirectoryHandle,
		prefix: string,
		depth: number
	): Promise<void> {
		const entries: Array<[string, FileSystemHandle]> = [];
		for await (const entry of handle.entries()) {
			if (entry[0].startsWith('.')) continue;
			entries.push(entry);
		}
		entries.sort(([left], [right]) => PATH_COLLATOR.compare(left, right));
		for (const [name, entry] of entries) {
			const relPath = prefix ? `${prefix}/${name}` : name;
			if (entry.kind === 'directory') {
				if (depth < maxDepth) {
					// SAFETY: `kind` is 'directory' only on directory handles.
					await walk(entry as FileSystemDirectoryHandle, relPath, depth + 1);
				}
				continue;
			}
			if (!isSupportedMediaFileName(name)) continue;
			// SAFETY: every handle that is not a directory is a file handle.
			collected.push({ path: relPath, file: await (entry as FileSystemFileHandle).getFile() });
		}
	}
	await walk(directory, '', 0);
	collected.sort((left, right) => PATH_COLLATOR.compare(left.path, right.path));
	return collected.map((entry) => entry.file);
}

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

function pickFolderWithInput(): Promise<{ name: string; files: File[] } | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		input.webkitdirectory = true;
		input.hidden = true;
		document.body.append(input);
		const finish = () => {
			const all = [...(input.files ?? [])];
			input.remove();
			if (all.length === 0) {
				resolve(null);
				return;
			}
			const firstPath = all[0]?.webkitRelativePath || '';
			const folderName = firstPath.split('/')[0] || all[0]?.name || 'folder';
			const supported = all
				.filter((file) => !file.name.startsWith('.') && isSupportedMediaFileName(file.name))
				.toSorted((left, right) =>
					PATH_COLLATOR.compare(
						left.webkitRelativePath || left.name,
						right.webkitRelativePath || right.name
					)
				);
			resolve({ name: folderName, files: supported });
		};
		input.addEventListener('change', finish, { once: true });
		input.addEventListener(
			'cancel',
			() => {
				input.remove();
				resolve(null);
			},
			{ once: true }
		);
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

/** Lets someone choose a folder of media and caption files. Closing the picker throws AbortError or returns null. */
export async function pickMediaFolder(): Promise<{ name: string; files: File[] } | null> {
	if (!window.showDirectoryPicker) return pickFolderWithInput();
	const directory = await window.showDirectoryPicker({
		id: 'video-media-import',
		mode: 'read'
	});
	return {
		name: directory.name,
		files: await collectDirectoryMediaFiles(directory)
	};
}
