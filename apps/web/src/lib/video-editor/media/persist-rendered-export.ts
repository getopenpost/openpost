import { saveExportFile } from '../workspace-fs/exports';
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
	sidecar?: { fileName: string; blob: Blob };
}

/** Save one completed in-memory artifact exactly once on the main thread. */
export async function saveRenderedExportArtifact(
	projectId: string,
	rendered: RenderedExportArtifact
): Promise<RenderExportResult> {
	const saved = await saveExportFile(projectId, rendered.fileName, rendered.blob);
	if (rendered.sidecar) {
		await saveExportFile(projectId, rendered.sidecar.fileName, rendered.sidecar.blob);
	}
	return {
		...saved,
		blob: rendered.blob,
		renderPath: rendered.renderPath,
		fallbackReason: rendered.fallbackReason,
		reencodedSeconds: rendered.reencodedSeconds
	};
}
