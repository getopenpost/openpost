import type { Run } from './api';
import { findStep } from './catalog';
import { m } from '#lib/paraglide/messages.js';

/** The step read broken text, so the same input fails the same way every time. */
export function failedOnBadInput(run: Pick<Run, 'state' | 'error'>): boolean {
	return run.state === 'failed' && /^text is not valid json/i.test(run.error?.trim() ?? '');
}

/** The text a run started with, when the failed step read exactly that and it can be corrected. */
export function correctableText(
	run: Pick<Run, 'state' | 'error' | 'steps' | 'definition' | 'source'>
): string | undefined {
	if (!failedOnBadInput(run)) return undefined;
	const failed = run.steps?.find((step) => step.state === 'failed');
	const step = failed && findStep(run.definition.steps, failed.step_id);
	const body = run.source.body;
	if (step?.inputs?.text?.reference !== 'source.body' || failed?.inputs?.text !== body)
		return undefined;
	return String(body ?? '');
}

/** What is wrong with text that must be JSON, or '' when it is fine. */
export function jsonProblem(text: string): string {
	try {
		JSON.parse(text);
		return '';
	} catch {
		// The last words, without the brackets and quotes around them.
		const end = text
			.match(/[\p{L}\p{N}][^"{}[\]:,]*/gu)
			?.at(-1)
			?.trim()
			.slice(-40);
		return end && endsEarly(text)
			? m.workflows_error_json_cut({ end })
			: m.workflows_error_json_fix();
	}
}

/** Whether JSON stops inside a string, list or object that never closes. */
function endsEarly(text: string): boolean {
	const open: string[] = [];
	let quoted = false;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quoted) {
			if (char === '\\') index++;
			else if (char === '"') quoted = false;
		} else if (char === '"') quoted = true;
		else if (char === '{') open.push('}');
		else if (char === '[') open.push(']');
		else if ((char === '}' || char === ']') && open.pop() !== char) return false;
	}
	return quoted || open.length > 0;
}
