/* Which definitions cannot run on this device, and when newly ready ones need a repaint. */
import { SvelteMap } from 'svelte/reactivity';
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import type { DefinitionProblem } from './types';

const problems = new SvelteMap<string, DefinitionProblem[]>();
let revision = $state(0);

export const definitionStatus = {
	/** Grows whenever a picture drawn earlier may look different now. */
	get revision(): number {
		return revision;
	},
	problemsOf(reference: string): DefinitionProblem[] | undefined {
		return problems.get(reference);
	},
	/** First failure message for a refused definition, including its line number when known. */
	reasonOf(reference: string): string | undefined {
		const first = problems.get(reference)?.[0];
		if (!first) return undefined;
		return first.line
			? m.video_editor_definition_line({ line: first.line, message: first.message })
			: first.message;
	},
	changed(): void {
		revision += 1;
	},
	/** Clips that use it show a plain cut or no effect from now on; said once. */
	refuse(reference: string, name: string, reasons: DefinitionProblem[]): void {
		if (problems.has(reference)) return;
		problems.set(reference, reasons);
		revision += 1;
		// Export workers have no page to show it on; the page tests the same shader itself.
		if (typeof document !== 'undefined')
			showToast(m.video_editor_definition_refused({ name }), 'error');
	},
	accept(reference: string): void {
		if (problems.delete(reference)) revision += 1;
	},
	clear(): void {
		problems.clear();
		revision += 1;
	}
};
