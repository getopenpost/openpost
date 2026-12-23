import { projectExportFilePath } from '@openpost/editor-shared/workspace';
import { readExportFile, saveExportFile } from '../workspace-fs/exports';
import type { InstantPlanKind } from '../export/instant-plan';

/** Which path produced an export, so the dialog, queue and agents can say so. */
export interface ExportPathReport {
	renderPath: InstantPlanKind;
	/** Why a planned instant export rendered instead. */
	fallbackReason?: string;
	/** Seconds of video that were re-encoded: 0 when video packets were copied. */
	reencodedSeconds: number;
}

export interface RenderExportResult extends ExportPathReport {
	fileName: string;
	relPath: string;
	blob: Blob;
	/** Why the export ran on the page instead of the export worker. */
	threadFallbackReason?: string;
}

export interface RenderedExportArtifact extends ExportPathReport {
	fileName: string;
	blob: Blob;
	/** Deletes the temporary file behind `blob`, which cannot be read afterwards. */
	discardScratch(): Promise<void>;
	sidecar?: { fileName: string; blob: Blob };
}

/**
 * Save one finished artifact into the project exactly once, then read it from there. The temporary
 * copy goes away either way: a long export is gigabytes that nobody can see or delete.
 */
export async function saveRenderedExportArtifact(
	projectId: string,
	rendered: RenderedExportArtifact
): Promise<RenderExportResult> {
	try {
		const saved = await saveExportFile(projectId, rendered.fileName, rendered.blob);
		const file = await readExportFile(projectExportFilePath(projectId, saved.fileName));
		if (!file) throw new Error('The saved export cannot be read back.');
		if (rendered.sidecar) {
			await saveExportFile(projectId, rendered.sidecar.fileName, rendered.sidecar.blob);
		}
		return {
			...saved,
			blob: file.slice(0, file.size, rendered.blob.type),
			renderPath: rendered.renderPath,
			fallbackReason: rendered.fallbackReason,
			reencodedSeconds: rendered.reencodedSeconds
		};
	} finally {
		await rendered.discardScratch();
	}
}
