import { BufferTarget, type Target } from 'mediabunny';
import {
	createStreamingOutputTarget,
	createWritableOutputTarget,
	type StreamingOutputTarget
} from '#lib/video/stream-target.ts';
import { openExportFile } from '../workspace-fs/exports';

/** Earlier versions kept every export here before copying it into the project. */
const OLD_SCRATCH_DIRECTORY = 'openpost-export-scratch';

export interface ExportTarget {
	target: Target;
	fileName: string;
	/** Path in the project's folder; absent for an export that is not kept there. */
	relPath?: string;
	/** The complete file, once the output is finalized. */
	finish(): Promise<Blob>;
	/** Stops writing and deletes the file, finished or not. */
	discard(): Promise<void>;
}

function streamed(
	output: StreamingOutputTarget,
	name: Pick<ExportTarget, 'fileName' | 'relPath'>,
	mimeType: string
): ExportTarget {
	return {
		...name,
		target: output.target,
		finish: () => output.file(name.fileName, mimeType),
		discard: () => output.discard()
	};
}

async function removeOldScratch(): Promise<void> {
	try {
		const root = await navigator.storage.getDirectory();
		await root.removeEntry(OLD_SCRATCH_DIRECTORY, { recursive: true });
	} catch {
		// Usually it no longer exists. Cleanup must not block a new export.
	}
}

/**
 * Where an export is written. With a project it is the final file in the project's folder, which
 * stays empty until the export is complete. Without one it is a temporary file, or memory where
 * the browser has no file storage.
 */
export async function createExportTarget(
	fileName: string,
	mimeType: string,
	{ projectId, signal }: { projectId?: string; signal?: AbortSignal }
): Promise<ExportTarget> {
	if (projectId) {
		void removeOldScratch();
		const file = await openExportFile(projectId, fileName);
		const output = createWritableOutputTarget(
			file.writable,
			() => file.handle.getFile(),
			file.remove,
			signal,
			null
		);
		return streamed(output, file, mimeType);
	}
	try {
		return streamed(await createStreamingOutputTarget(signal), { fileName }, mimeType);
	} catch {
		const target = new BufferTarget();
		return {
			target,
			fileName,
			async finish() {
				if (!target.buffer) throw new Error('Render produced no data.');
				return new Blob([target.buffer], { type: mimeType });
			},
			async discard() {}
		};
	}
}
