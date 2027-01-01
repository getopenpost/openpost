import { CloudCreationDenied } from '#lib/cloud-creation.ts';
import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorPreset } from './types';

/**
 * Creates a design in the workspace, or on this device when there is no workspace or it cannot take
 * new designs. Other failures stay failures.
 */
export async function createDesignOrLocal(
	workspaceID: string,
	cloud: () => Promise<{ id: string }>,
	local: () => Promise<{ id: string }>
): Promise<{ id: string; denied?: CloudCreationDenied }> {
	if (!workspaceID) return { id: (await local()).id };
	try {
		return { id: (await cloud()).id };
	} catch (cause) {
		if (!(cause instanceof CloudCreationDenied)) throw cause;
		return { id: (await local()).id, denied: cause };
	}
}

export function customImageEditorPreset(width: number, height: number): ImageEditorPreset {
	return {
		key: 'custom',
		name: m.common_custom_size(),
		width_px: width,
		height_px: height,
		default_format: 'png',
		profiles: []
	};
}
