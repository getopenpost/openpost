import { browser } from '$app/env';
import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';
import { z } from 'zod';

const positionsSchema = z.record(
	z.string(),
	z.object({ x: z.number().finite(), y: z.number().finite() })
);
export type CanvasPositions = z.infer<typeof positionsSchema>;

function storageKey(workspaceID: string, workflowID: string): string {
	return `openpost-workflow-canvas-v1:${JSON.stringify([workspaceID, workflowID])}`;
}

export function readCanvasPositions(
	workspaceID: string,
	workflowID: string,
	inBrowser = browser
): CanvasPositions {
	if (!inBrowser || !workspaceID || !workflowID) return {};
	const value = readLocalStorage(storageKey(workspaceID, workflowID));
	if (!value) return {};
	try {
		const parsed = positionsSchema.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : {};
	} catch {
		return {};
	}
}

export function writeCanvasPositions(
	workspaceID: string,
	workflowID: string,
	positions: CanvasPositions,
	inBrowser = browser
): boolean {
	if (!inBrowser || !workspaceID || !workflowID) return false;
	const key = storageKey(workspaceID, workflowID);
	const serialized = JSON.stringify(positions);
	writeLocalStorage(key, serialized);
	// Confirm the write stuck; a blocked or full browser store leaves the key absent or stale.
	return readLocalStorage(key) === serialized;
}

const PANES_KEY = 'openpost-workflow-step-panes';
const panesSchema = z.object({
	input: z.number().min(0.1).max(0.85),
	output: z.number().min(0.1).max(0.85),
	/** A trigger has no input, so its test data gets more room. */
	trigger: z.number().min(0.1).max(0.85)
});
/** How much of the step workspace each side takes, as a fraction of its width. */
export type StepPanes = z.infer<typeof panesSchema>;
export const DEFAULT_PANES: StepPanes = { input: 0.29, output: 0.31, trigger: 0.5 };

export function readStepPanes(inBrowser = browser): StepPanes {
	if (!inBrowser) return DEFAULT_PANES;
	const raw = readLocalStorage(PANES_KEY);
	if (!raw) return DEFAULT_PANES;
	try {
		const parsed = panesSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : DEFAULT_PANES;
	} catch {
		return DEFAULT_PANES;
	}
}

export function writeStepPanes(panes: StepPanes, inBrowser = browser): void {
	if (!inBrowser) return;
	writeLocalStorage(PANES_KEY, JSON.stringify(panes));
}
