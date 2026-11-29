import { describe, expect, it } from 'vitest';
import { orderTriageThread, triageCommand } from './inbox-triage';

function comment(id: string, minute: number, parent = '') {
	return {
		id,
		remote_id: `remote-${id}`,
		parent_remote_id: parent ? `remote-${parent}` : '',
		created_at: new Date(Date.UTC(2026, 7, 20, 10, minute)).toISOString()
	};
}

describe('orderTriageThread', () => {
	it('puts the newest question first and keeps each reply under its parent in conversation order', () => {
		const ordered = orderTriageThread([
			comment('old-spam', 0),
			comment('reply-late', 40, 'old-spam'),
			comment('fresh-question', 50),
			comment('reply-early', 10, 'old-spam')
		]);

		expect(ordered.map((item) => item.id)).toEqual([
			'fresh-question',
			'old-spam',
			'reply-early',
			'reply-late'
		]);
	});

	it('keeps replies whose parent is not loaded as top-level comments', () => {
		const ordered = orderTriageThread([comment('a', 1), comment('orphan', 5, 'missing')]);

		expect(ordered.map((item) => item.id)).toEqual(['orphan', 'a']);
	});
});

describe('triageCommand', () => {
	// A stand-in for a DOM element: `closest` answers for the selectors it sits inside.
	function inside(...matches: string[]) {
		return {
			closest: (selector: string) => (matches.some((match) => selector.includes(match)) ? {} : null)
		};
	}
	function press(key: string, init: Partial<KeyboardEvent> = {}) {
		return triageCommand({
			key,
			target: null,
			defaultPrevented: false,
			isComposing: false,
			metaKey: false,
			ctrlKey: false,
			altKey: false,
			shiftKey: false,
			...init
		});
	}

	it('maps j, k, r and e to triage commands', () => {
		expect([press('j'), press('k'), press('r'), press('e')]).toEqual([
			'next',
			'previous',
			'reply',
			'archive'
		]);
	});

	it('leaves typing, modified shortcuts and dialogs alone', () => {
		expect(press('j', { target: inside('textarea') as unknown as EventTarget })).toBeNull();
		expect(press('e', { target: inside('role="dialog"') as unknown as EventTarget })).toBeNull();
		expect(press('r', { metaKey: true })).toBeNull();
		expect(press('J', { shiftKey: true })).toBeNull();
		expect(press('x')).toBeNull();
		expect(press('j', { target: inside() as unknown as EventTarget })).toBe('next');
	});
});
