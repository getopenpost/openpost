import { saveExportFile } from '../workspace-fs/exports';
import type { InstantPlanKind } from '../export/instant-plan';

/** Which path produced an export, so the dialog, queue and agents can say so. */
export interface ExportPathReport {
	renderPath: InstantPlanKind;
	/** Why a planned instant export rendered instead. */
	fallbackReason?: string;
	/** Seconds of video that were re-encoded: 0 when video packets were copied. */
	reencodedSeconds: number;
	/** Seconds of video served directly from the render-ahead piece store. */
	cachedSeconds?: number;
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
	/** Path in the project's folder; absent when the export was not written there. */
	relPath?: string;
	blob: Blob;
	/** Deletes the file behind `blob`, which cannot be read afterwards. */
	discard(): Promise<void>;
	sidecar?: { fileName: string; blob: Blob };
}

/** Complete an export that was written into its project: captions go next to it. */
export async function saveRenderedExportArtifact(
	projectId: string,
	{ relPath, sidecar, discard, ...rendered }: RenderedExportArtifact
): Promise<RenderExportResult> {
	try {
		if (relPath === undefined) throw new Error('The export was not written to its project.');
		if (sidecar) await saveExportFile(projectId, sidecar.fileName, sidecar.blob);
		return { ...rendered, relPath };
	} catch (error) {
		await discard();
		throw error;
	}
}
