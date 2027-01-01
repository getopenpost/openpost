import type { Workspace } from '#lib/api/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

export type CloudCreationBlock = 'plan' | 'access';

/** A workspace that cannot take new cloud work. Editors catch it and keep the work on this device. */
export class CloudCreationDenied extends Error {
	/** The HTTP status behind the refusal, which `toUserMessage` explains. */
	readonly status: 402 | 403;

	constructor(
		readonly workspaceId: string,
		readonly reason: CloudCreationBlock
	) {
		super('Cloud creation unavailable');
		this.name = 'CloudCreationDenied';
		this.status = reason === 'plan' ? 402 : 403;
	}
}

/** Why this workspace cannot take new cloud work. What it says about itself outranks an earlier refusal. */
export function cloudCreationBlock(
	workspace: Workspace | null,
	denied?: CloudCreationDenied
): CloudCreationBlock | undefined {
	if (!workspace) return;
	if (!workspace.can_edit) return 'access';
	if (workspace.plan_required) return 'plan';
	if (denied?.workspaceId === workspace.id) return denied.reason;
}

/** Call before a request that creates cloud work, so a known refusal never reaches the server. */
export function assertCloudCreation(workspaceId: string): void {
	const workspace = workspaceCtx.currentWorkspace;
	if (workspace?.id !== workspaceId) return;
	const reason = cloudCreationBlock(workspace);
	if (reason) throw new CloudCreationDenied(workspaceId, reason);
}

/** The refusal in a response to a request that creates cloud work, if it is one. */
export function cloudCreationDenial(
	workspaceId: string,
	response: Pick<Response, 'status'>
): CloudCreationDenied | undefined {
	if (response.status === 402) return new CloudCreationDenied(workspaceId, 'plan');
	if (response.status === 403) return new CloudCreationDenied(workspaceId, 'access');
}

/**
 * Reads the workspace again after the server refused what the cached one allowed. Call it once the
 * new work is open, because pages that need a plan leave for checkout when they learn it is missing.
 */
export function refreshAfterDenial(denied: CloudCreationDenied | undefined): void {
	if (!denied || cloudCreationBlock(workspaceCtx.currentWorkspace)) return;
	void workspaceCtx.loadWorkspaces().catch(() => undefined);
}
