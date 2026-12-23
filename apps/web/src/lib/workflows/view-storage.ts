import { browser } from '$app/env';
import { z } from 'zod';

const positionsSchema = z.record(
	z.string(),
	z.object({ x: z.number().finite(), y: z.number().finite() })
);
export type CanvasPositions = z.infer<typeof positionsSchema>;

function storageKey(workspaceID: string, workflowID: string): string {
	return `openpost-workflow-canvas-v1:${JSON.stringify([workspaceID, workflowID])}`;
}

export function readCanvasPositions(workspaceID: string, workflowID: string): CanvasPositions {
	if (!browser || !workspaceID || !workflowID) return {};
	try {
		const value = localStorage.getItem(storageKey(workspaceID, workflowID));
		if (!value) return {};
		const parsed = positionsSchema.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : {};
	} catch {
		return {};
	}
}

export function writeCanvasPositions(
	workspaceID: string,
	workflowID: string,
	positions: CanvasPositions
): boolean {
	if (!browser || !workspaceID || !workflowID) return false;
	try {
		localStorage.setItem(storageKey(workspaceID, workflowID), JSON.stringify(positions));
		return true;
	} catch {
		// A blocked browser store must not prevent editing or local undo.
		return false;
	}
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

export function readStepPanes(): StepPanes {
	if (!browser) return DEFAULT_PANES;
	try {
		return panesSchema.parse(JSON.parse(localStorage.getItem(PANES_KEY) ?? ''));
	} catch {
		return DEFAULT_PANES;
	}
}

export function writeStepPanes(panes: StepPanes): void {
	if (!browser) return;
	try {
		localStorage.setItem(PANES_KEY, JSON.stringify(panes));
	} catch {
		// A blocked browser store only loses the widths.
	}
}
