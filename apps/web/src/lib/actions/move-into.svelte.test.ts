import { expect, it } from 'vitest';
import { moveInto } from './move-into.ts';

it('keeps focus and selection when the builder moves between mounted slots', () => {
	const root = document.createElement('div');
	const first = document.createElement('div');
	const next = document.createElement('div');
	const input = document.createElement('textarea');
	input.value = 'Draft text';
	root.append(input, first, next);
	document.body.append(root);
	const action = moveInto(input, first);
	try {
		input.focus();
		input.setSelectionRange(2, 5);
		action.update(next);
		expect(document.activeElement).toBe(input);
		expect(input.selectionEnd).toBe(5);
		action.update(undefined);
		expect(input.hidden).toBe(true);
	} finally {
		action.destroy();
		root.remove();
	}
});
